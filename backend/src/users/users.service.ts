import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import * as bcrypt from 'bcryptjs';
import { unlink } from 'fs/promises';
import { join } from 'path';
import { assertUserDeletable } from './user-links';
import {
  CUSTOMER_ADMIN_ROLE, assertProviderManaged, assertProviderRoleSet,
} from '../customer-companies/customer-admin';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { OPEN_ALLOCATION_STATUSES } from '../assets/allocation-status';
import { EMPLOYEE_COLUMNS, EMPLOYEE_IMPORT_NOTES } from './employee-sheet';
import type { EmployeeSheetRow } from './employee-sheet';
import { USER_COLUMNS, USER_IMPORT_NOTES, BASE_STAFF_ROLE } from './user-sheet';
import {
  exportSheet, importTemplate, readSheet, rowReader, asText, errorText,
  tenantDateFormat,
} from '../lib/spreadsheet';
import type { ImportResult } from '../lib/spreadsheet';

/**
 * The password a NEW employee gets from the Employee Master import when their
 * Password cell is blank (client request). Existing employees are never given
 * it — a blank cell leaves their password alone.
 */
export const DEFAULT_EMPLOYEE_PASSWORD = '12345678';

/**
 * What every user read returns. Internal staff *are* the employees, so the
 * Employee Master fields ride on the user row — and because this is a hand-built
 * projection, a column added to the schema reaches no screen until it is listed
 * here.
 */
const USER_SELECT = {
  id: true,
  username: true,
  name: true,
  email: true,
  isActive: true,
  createdAt: true,
  employeeId: true,
  photoUrl: true,
  department: true,
  designation: true,
  phone: true,
  managerId: true,
  manager: { select: { id: true, name: true, username: true } },
  // Set only for a client's customer admin on the Users screen — names the client they act for.
  customerCompanyId: true,
  customerCompany: { select: { id: true, name: true } },
  userRoles: { include: { role: true } },
};

@Injectable()
export class UsersService {
  constructor(private prisma: PrismaService) {}

  // Staff only by default, so assignee/owner pickers never show a client's people.
  // The Users admin page opts in to the provider's other logins — every customer
  // admin, linked or not. A client's employees are never listed here: their own
  // admin manages them in My Team.
  async findAll(clientId: string, includeCustomerAdmins = false) {
    return this.prisma.user.findMany({
      where: includeCustomerAdmins
        ? {
            clientId,
            OR: [
              { customerCompanyId: null },
              { userRoles: { some: { role: { name: CUSTOMER_ADMIN_ROLE } } } },
            ],
          }
        : { clientId, customerCompanyId: null },
      select: USER_SELECT,
    });
  }

  async findOne(id: string, clientId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id, clientId },
      select: USER_SELECT,
    });
    if (!user) throw new NotFoundException('User not found');
    return user;
  }

  async create(dto: CreateUserDto, clientId: string, actorId: string) {
    const existing = await this.prisma.user.findFirst({
      where: { OR: [{ username: dto.username }, { email: dto.email }] },
    });
    if (existing) throw new ConflictException('Username or email already exists');

    const client = await this.prisma.client.findUnique({
      where: { id: clientId },
      include: { license: true },
    });
    if (!client?.license || client.license.status !== 'ACTIVE' || client.license.expiryDate < new Date()) {
      throw new BadRequestException('No active license for this organization');
    }

    const activeUserCount = await this.prisma.user.count({ where: { clientId } });
    if (activeUserCount >= client.license.maxUsers) {
      throw new BadRequestException('User seat limit reached for your license');
    }

    const employeeId = dto.employeeId?.trim() || null;
    if (employeeId) await this.assertEmployeeIdFree(clientId, employeeId);
    if (dto.managerId) await this.assertManager(dto.managerId, clientId);
    // Checked before the user is written, so a bad role set never leaves a role-less login.
    const roleIds = dto.roleIds ?? [];
    if (roleIds.length) await this.assertRoleSet({ id: '', customerCompanyId: null }, roleIds, clientId);

    const passwordHash = await bcrypt.hash(dto.password, 12);
    const user = await this.prisma.user.create({
      data: {
        username: dto.username,
        name: dto.name?.trim() || null,
        email: dto.email,
        passwordHash,
        clientId,
        employeeId,
        department: dto.department?.trim() || null,
        designation: dto.designation?.trim() || null,
        phone: dto.phone?.trim() || null,
        managerId: dto.managerId || null,
        createdBy: actorId,
        updatedBy: actorId,
        ...(roleIds.length
          ? { userRoles: { create: roleIds.map((roleId) => ({ roleId, createdBy: actorId })) } }
          : {}),
      },
    });
    return { id: user.id, username: user.username, name: user.name, email: user.email };
  }

  async update(id: string, dto: UpdateUserDto, clientId: string, actorId: string) {
    await assertProviderManaged(this.prisma, id, clientId);
    // Guard the unique username/email so a clash returns 409, not a raw 500.
    if (dto.username || dto.email) {
      const conflict = await this.prisma.user.findFirst({
        where: {
          id: { not: id },
          OR: [
            ...(dto.username ? [{ username: dto.username }] : []),
            ...(dto.email ? [{ email: dto.email }] : []),
          ],
        },
      });
      if (conflict) throw new ConflictException('Username or email already exists');
    }

    const data: Record<string, unknown> = { ...dto, updatedBy: actorId };
    if (typeof data.name === 'string') data.name = (data.name as string).trim() || null;

    // Employee fields: an emptied box arrives as '' or null and clears the value.
    for (const field of ['employeeId', 'department', 'designation', 'phone'] as const) {
      if (dto[field] !== undefined) data[field] = dto[field]?.trim() || null;
    }
    if (data.employeeId) await this.assertEmployeeIdFree(clientId, data.employeeId as string, id);
    if (dto.managerId !== undefined) {
      data.managerId = dto.managerId || null;
      if (data.managerId) {
        if (data.managerId === id) throw new BadRequestException('A user cannot be their own manager');
        await this.assertManager(data.managerId as string, clientId);
      }
    }

    if (dto.password) {
      data.passwordHash = await bcrypt.hash(dto.password, 12);
      delete data.password;
    }
    await this.prisma.user.update({ where: { id }, data });
    return this.findOne(id, clientId);
  }

  // ---- Employee Master photo (client request) ----

  /** Only an internal staff member of this tenant has an employee photo. */
  private async staffForPhoto(id: string, clientId: string) {
    const user = await this.prisma.user.findFirst({ where: { id, clientId, customerCompanyId: null }, select: { id: true, photoUrl: true } });
    if (!user) throw new NotFoundException('Employee not found');
    return user;
  }

  private async unlinkPhoto(photoUrl?: string | null) {
    if (photoUrl?.startsWith('/uploads/employees/')) {
      await unlink(join(process.cwd(), photoUrl.replace(/^\//, ''))).catch(() => undefined);
    }
  }

  async setPhoto(id: string, file: Express.Multer.File | undefined, clientId: string, actorId: string) {
    if (!file) throw new BadRequestException('Choose a photo');
    try {
      const user = await this.staffForPhoto(id, clientId);
      await this.prisma.user.update({ where: { id }, data: { photoUrl: `/uploads/employees/${file.filename}`, updatedBy: actorId } });
      await this.unlinkPhoto(user.photoUrl);
      return this.findOne(id, clientId);
    } catch (e) {
      await unlink(file.path).catch(() => undefined);
      throw e;
    }
  }

  async removePhoto(id: string, clientId: string, actorId: string) {
    const user = await this.staffForPhoto(id, clientId);
    await this.prisma.user.update({ where: { id }, data: { photoUrl: null, updatedBy: actorId } });
    await this.unlinkPhoto(user.photoUrl);
    return this.findOne(id, clientId);
  }

  async remove(id: string, clientId: string) {
    await assertProviderManaged(this.prisma, id, clientId);
    const user = await this.findOne(id, clientId);
    await assertUserDeletable(this.prisma, id, user.name?.trim() || user.username);
    await this.prisma.user.delete({ where: { id } });
    return { message: 'User deleted' };
  }


  // ---- Employee Master import / export -------------------------------------

  /**
   * Every internal staff member as a spreadsheet, in the columns the importer
   * accepts — so an export can be edited and posted straight back. Customer
   * contacts are never employees, so they are out of it by the same rule
   * `findAll` applies.
   */
  async exportEmployees(clientId: string) {
    const staff = await this.prisma.user.findMany({
      where: { clientId, customerCompanyId: null },
      orderBy: [{ employeeId: 'asc' }, { username: 'asc' }],
      select: {
        id: true, employeeId: true, name: true, username: true, email: true,
        department: true, designation: true, phone: true, isActive: true,
        manager: { select: { name: true, username: true } },
      },
    });

    // One grouped count rather than a query per person — the Assets held column
    // reads exactly what the list screen's Assets column does.
    const held = await this.prisma.assetAllocation.groupBy({
      by: ['employeeUserId'],
      where: { clientId, status: { in: OPEN_ALLOCATION_STATUSES } },
      _count: { _all: true },
    });
    const counts = new Map(held.map((h) => [h.employeeUserId, h._count._all]));

    const rows: EmployeeSheetRow[] = staff.map((u) => ({ ...u, assetsHeld: counts.get(u.id) ?? 0 }));
    return exportSheet('Employees', EMPLOYEE_COLUMNS, rows, await tenantDateFormat(this.prisma, clientId));
  }

  /** The blank template: the same columns, minus the ones an import cannot set. */
  employeeImportTemplate() {
    return importTemplate('Employees', EMPLOYEE_COLUMNS, EMPLOYEE_IMPORT_NOTES);
  }

  /**
   * Bulk add/update from a spreadsheet, matched on employee ID and falling back
   * to username.
   *
   * Every row goes through the ordinary `create` / `update`, so the licence seat
   * limit, the unique employee ID and the username/email conflict check apply
   * exactly as they do on the form. Rows run **serially**: the seat limit and the
   * uniqueness checks count what earlier rows have already written, which a
   * `Promise.all` would race past.
   *
   * Roles come with it (client request — a migration can't stop to assign roles
   * by hand on the live site): a new employee gets **Viewer**, and a staff member
   * named in someone's Manager cell gets **Manager** in place of Viewer (Manager
   * carries every Viewer right; other roles, e.g. Admin, are kept). So the usual
   * run is two imports — the people, then the sheet with the Manager column.
   */
  async importEmployees(clientId: string, actorId: string, file?: Express.Multer.File): Promise<ImportResult> {
    const records = readSheet(file);
    const result: ImportResult = { created: 0, updated: 0, skipped: 0, errors: [], notes: [] };
    // New employees given DEFAULT_EMPLOYEE_PASSWORD because their cell was blank.
    const defaulted: string[] = [];

    const column = (header: string) => EMPLOYEE_COLUMNS.find((c) => c.header === header)!;
    const COLS = {
      employeeId: column('Employee ID'),
      name: column('Employee name'),
      username: column('Username'),
      email: column('Email'),
      password: column('Password'),
      department: column('Department'),
      designation: column('Designation'),
      phone: column('Phone'),
      manager: column('Manager'),
      status: column('Status'),
    };

    // The two roles the import hands out (see above).
    const [viewerRole, managerRole] = await Promise.all(
      ['Viewer', 'Manager'].map((name) => this.prisma.role.findFirst({ where: { clientId, name }, select: { id: true } })),
    );
    if (!viewerRole || !managerRole) throw new BadRequestException('The Viewer and Manager roles must both exist');

    // The staff member a Manager cell names — by employee ID, full name or
    // username, ignoring case — looked up per row, so someone an earlier row of
    // this sheet created is found too. Between people of one name, the one
    // active person wins; otherwise the name is ambiguous.
    const findManager = async (text: string) => {
      const exact = { equals: text, mode: 'insensitive' as const };
      const hits = await this.prisma.user.findMany({
        where: { clientId, customerCompanyId: null, OR: [{ employeeId: exact }, { name: exact }, { username: exact }] },
        select: { id: true, isActive: true, userRoles: { select: { roleId: true } } },
      });
      const active = hits.filter((u) => u.isActive);
      const pick = hits.length === 1 ? hits : active.length === 1 ? active : [];
      if (!pick.length) {
        throw new BadRequestException(
          hits.length
            ? `Manager: more than one staff user is named "${text}" — use their employee ID`
            : `Manager: no staff user matches "${text}"`,
        );
      }
      return pick[0];
    };

    for (const [i, record] of records.entries()) {
      const line = i + 2; // the header is row 1, so a sheet row is its index + 2
      try {
        // A trailing blank row is the normal shape of a hand-edited sheet, not an error.
        if (!Object.values(record).some((v) => asText(v))) continue;

        const read = rowReader(record);
        const cell = (c: keyof typeof COLS) => asText(read(COLS[c]));
        const employeeId = cell('employeeId');
        const username = cell('username');

        const byCode = employeeId
          ? await this.prisma.user.findFirst({
              where: { clientId, customerCompanyId: null, employeeId },
              select: { id: true },
            })
          : null;
        const matched =
          byCode ??
          (username
            ? await this.prisma.user.findFirst({
                where: { clientId, customerCompanyId: null, username },
                select: { id: true },
              })
            : null);

        // A blank cell on an update means "leave it alone", so only the columns
        // the sheet actually carries are sent — the DTO's undefined-skips-the-field
        // rule does the rest.
        const fields: Record<string, unknown> = {};
        for (const key of ['name', 'department', 'designation', 'phone'] as const) {
          const v = cell(key);
          if (v) fields[key] = v;
        }

        const managerCell = cell('manager');
        if (managerCell) {
          // "none" is the one way a sheet can *clear* a value: a manager is a
          // reporting line an employee can genuinely leave, unlike a blank cell,
          // which means the row simply says nothing about it.
          if (['none', 'no manager', '-'].includes(managerCell.toLowerCase())) {
            fields.managerId = null;
          } else {
            const manager = await findManager(managerCell);
            if (matched && manager.id === matched.id) throw new BadRequestException('A user cannot be their own manager');
            // Named as someone's manager: Manager in place of Viewer, other roles kept.
            const roleIds = manager.userRoles.map((r) => r.roleId);
            if (!roleIds.includes(managerRole.id)) {
              await this.assignRoles(
                manager.id, [...roleIds.filter((id) => id !== viewerRole.id), managerRole.id], clientId, actorId,
              );
            }
            fields.managerId = manager.id;
          }
        }

        const status = cell('status');
        if (status) {
          const on = ['active', 'yes', 'true', 'y', '1'];
          const off = ['inactive', 'no', 'false', 'n', '0'];
          const want = status.toLowerCase();
          if (!on.includes(want) && !off.includes(want)) {
            throw new BadRequestException(`Status: "${status}" is not Active or Inactive`);
          }
          fields.isActive = on.includes(want);
        }

        const email = cell('email');
        const password = cell('password');

        if (matched) {
          // Username is the fallback match key, so an import never rewrites it —
          // renaming a login is an edit on the Users screen.
          if (employeeId) fields.employeeId = employeeId;
          if (email) fields.email = email;
          if (password) fields.password = password;
          await this.update(matched.id, fields as UpdateUserDto, clientId, actorId);
          result.updated += 1;
        } else {
          if (!username) throw new BadRequestException('Username is required to add a new employee');
          if (!email) throw new BadRequestException('Email is required to add a new employee');
          // A blank password on a NEW employee takes the default (client request);
          // one typed is used as typed, and must still be 8 characters.
          if (password && password.length < 8) {
            throw new BadRequestException('Password must be at least 8 characters');
          }
          // isActive is not a create field — a new employee starts active, so a
          // row asking for Inactive is deactivated straight after.
          const { isActive, ...creatable } = fields;
          // A new employee starts as Viewer (an agent) — the import's one default role.
          const created = await this.create(
            { ...creatable, username, email, password: password || DEFAULT_EMPLOYEE_PASSWORD, employeeId: employeeId || undefined, roleIds: [viewerRole.id] } as CreateUserDto,
            clientId,
            actorId,
          );
          if (isActive === false) await this.update(created.id, { isActive: false }, clientId, actorId);
          if (!password) defaulted.push(cell('name') || username);
          result.created += 1;
        }
      } catch (e) {
        result.skipped += 1;
        result.errors.push({ row: line, message: errorText(e) });
      }
    }

    if (defaulted.length) {
      result.notes!.push({
        message: `${defaulted.length} new employee(s) had no password and were given the default ${DEFAULT_EMPLOYEE_PASSWORD} — ask them to change it (their name → Change Password): ${defaulted.slice(0, 20).join(', ')}${defaulted.length > 20 ? `, +${defaulted.length - 20} more` : ''}.`,
      });
    }
    return result;
  }

  // ---- Users screen import -------------------------------------------------

  /** The Users screen's blank template: login fields plus Roles. */
  userImportTemplate() {
    return importTemplate('Users', USER_COLUMNS, USER_IMPORT_NOTES);
  }

  /**
   * Bulk **add** logins from the Users screen. Add-only: a row whose username
   * (or email) already exists is skipped with a reason — existing users are
   * edited on the Users screen, never by a sheet.
   *
   * Every row goes through the ordinary `create` — seat limit and the
   * provider/client role rules (`assertRoleSet`) apply exactly as on the New
   * User form — and rows run serially, so a username repeated later in the same
   * sheet is caught as already existing. `create` is called directly, not through
   * the HTTP ValidationPipe, so the DTO's email and password checks are repeated
   * here, and every check runs before anything is written.
   */
  async importUsers(clientId: string, actorId: string, file?: Express.Multer.File): Promise<ImportResult> {
    const records = readSheet(file);
    const result: ImportResult = { created: 0, updated: 0, skipped: 0, errors: [] };

    const column = (header: string) => USER_COLUMNS.find((c) => c.header === header)!;
    const COLS = {
      username: column('Username'),
      name: column('Name'),
      email: column('Email'),
      password: column('Password'),
      roles: column('Roles'),
      status: column('Status'),
    };

    // The tenant's roles, once, matched by name the way an admin types them.
    const tenantRoles = await this.prisma.role.findMany({ where: { clientId }, select: { id: true, name: true } });
    const roleByName = new Map(tenantRoles.map((r) => [r.name.toLowerCase(), r]));
    const baseRole = roleByName.get(BASE_STAFF_ROLE.toLowerCase());
    /**
     * A Roles cell → role ids. Manager is a reporting line layered on Viewer,
     * never instead of it — every staff gate reads Viewer — so a cell naming
     * Manager gets Viewer added. Which combinations are allowed at all is
     * `assertRoleSet`'s call, the same as on the form.
     */
    const parseRoles = (text: string) => {
      const ids = new Set<string>();
      for (const raw of text.split(/[,;]/).map((s) => s.trim()).filter(Boolean)) {
        const role = roleByName.get(raw.toLowerCase());
        if (!role) throw new BadRequestException(`Roles: "${raw}" is not a role in your organization`);
        ids.add(role.id);
        if (role.name === 'Manager' && baseRole) ids.add(baseRole.id);
      }
      return [...ids];
    };

    for (const [i, record] of records.entries()) {
      const line = i + 2; // the header is row 1, so a sheet row is its index + 2
      try {
        // A trailing blank row is the normal shape of a hand-edited sheet, not an error.
        if (!Object.values(record).some((v) => asText(v))) continue;

        const read = rowReader(record);
        const cell = (c: keyof typeof COLS) => asText(read(COLS[c]));
        const username = cell('username');
        if (!username) throw new BadRequestException('Username is required');

        const name = cell('name');
        const email = cell('email');
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          throw new BadRequestException(`Email: "${email}" is not a valid email address`);
        }
        const password = cell('password');
        if (password && password.length < 8) throw new BadRequestException('Password must be at least 8 characters');

        let isActive: boolean | undefined;
        const status = cell('status');
        if (status) {
          const on = ['active', 'yes', 'true', 'y', '1'];
          const off = ['inactive', 'no', 'false', 'n', '0'];
          const want = status.toLowerCase();
          if (!on.includes(want) && !off.includes(want)) {
            throw new BadRequestException(`Status: "${status}" is not Active or Inactive`);
          }
          isActive = on.includes(want);
        }

        if (!email) throw new BadRequestException('Email is required');
        if (!password) throw new BadRequestException('Password is required, at least 8 characters');
        const rolesCell = cell('roles');
        const roleIds = rolesCell ? parseRoles(rolesCell) : null;

        // Add-only: an existing username is refused, never treated as an update —
        // a sheet must not be able to rewrite someone's password or roles by
        // reusing their login. Checked platform-wide (usernames and emails are
        // unique across tenants) and exact, as login and the New User form are:
        // "Agent1" is a different username from "agent1". `create` repeats the
        // check; these name which of the two clashed. The message never says
        // which organization holds it.
        if (await this.prisma.user.findFirst({ where: { username }, select: { id: true } })) {
          throw new ConflictException(`Username "${username}" already exists — choose another`);
        }
        if (await this.prisma.user.findFirst({ where: { email }, select: { id: true } })) {
          throw new ConflictException(`Email "${email}" is already in use`);
        }

        const created = await this.create(
          {
            username, email, password, name: name || undefined,
            // A blank cell still yields a usable login: the base staff role.
            roleIds: roleIds ?? (baseRole ? [baseRole.id] : []),
          },
          clientId,
          actorId,
        );
        // isActive is not a create field — a new user starts active.
        if (isActive === false) await this.update(created.id, { isActive: false }, clientId, actorId);
        result.created += 1;
      } catch (e) {
        result.skipped += 1;
        result.errors.push({ row: line, message: errorText(e) });
      }
    }

    return result;
  }

  /**
   * An employee id identifies one person inside the tenant. NULLs are distinct in
   * Postgres, so staff without one never collide; the DB unique index is the
   * backstop and this is the friendly 409.
   */
  private async assertEmployeeIdFree(clientId: string, employeeId: string, ignoreId?: string) {
    const clash = await this.prisma.user.findFirst({
      where: { clientId, employeeId, ...(ignoreId ? { NOT: { id: ignoreId } } : {}) },
      select: { name: true, username: true },
    });
    if (clash) {
      throw new ConflictException(
        `Employee ID ${employeeId} is already assigned to ${clash.name || clash.username}`,
      );
    }
  }

  /**
   * A manager is a staff user of this tenant carrying the **Manager** role — the
   * shape the Employee Master header picks from, and the person an asset request
   * is routed to for approval.
   *
   * Deliberately not the Admin role: Admin is an administrative right over the
   * tenant, not a reporting line, and conflating the two put every admin in every
   * employee's manager dropdown. Manager is layered on top of `Viewer` rather
   * than replacing it — a manager is still internal staff, and every existing
   * staff gate reads `Viewer`.
   */
  private async assertManager(managerId: string, clientId: string) {
    const manager = await this.prisma.user.findFirst({
      where: {
        id: managerId,
        clientId,
        customerCompanyId: null,
        userRoles: { some: { role: { name: 'Manager' } } },
      },
      select: { id: true },
    });
    if (!manager) throw new BadRequestException('Manager must be a staff user with the Manager role');
  }

  /**
   * Every role set written to a user passes here: the roles must be this
   * tenant's, and the provider/client split holds (no staff role for a client's
   * person, a linked admin's role fixed, one admin per client) — see
   * `customer-companies/customer-admin.ts`.
   */
  private async assertRoleSet(
    user: { id: string; customerCompanyId: string | null },
    roleIds: string[],
    clientId: string,
  ) {
    const owned = await this.prisma.role.findMany({
      where: { id: { in: roleIds }, clientId },
      select: { name: true },
    });
    if (owned.length !== new Set(roleIds).size) {
      throw new BadRequestException('One or more roles do not belong to your organization');
    }
    await assertProviderRoleSet(this.prisma, user, owned.map((r) => r.name));
  }

  async assignRoles(userId: string, roleIds: string[], clientId: string, actorId: string) {
    const target = await assertProviderManaged(this.prisma, userId, clientId);
    await this.assertRoleSet(target, roleIds, clientId);
    await this.assertKeepsManagerWhileReported(userId, roleIds, clientId);
    // Remove existing roles and reassign
    await this.prisma.userRole.deleteMany({ where: { userId } });
    await this.prisma.userRole.createMany({
      data: roleIds.map((roleId) => ({ userId, roleId, createdBy: actorId })),
    });
    return { message: 'Roles assigned' };
  }

  /**
   * Manager can't be taken off someone while people still report to them: the
   * manager link is checked only when it is set (`assertManager`), so dropping the
   * role afterwards left reportees under a plain Viewer, who then still got the My
   * Team screen. Reassign the reportees on the Employee Master first.
   */
  private async assertKeepsManagerWhileReported(userId: string, roleIds: string[], clientId: string) {
    const managerRole = await this.prisma.role.findFirst({ where: { clientId, name: 'Manager' }, select: { id: true } });
    if (!managerRole || roleIds.includes(managerRole.id)) return;
    const holds = await this.prisma.userRole.count({ where: { userId, roleId: managerRole.id } });
    if (!holds) return;
    const reports = await this.prisma.user.findMany({
      where: { clientId, managerId: userId, customerCompanyId: null },
      select: { name: true, username: true },
      orderBy: { name: 'asc' },
    });
    if (!reports.length) return;
    const names = reports.slice(0, 5).map((r) => r.name || r.username);
    const more = reports.length > 5 ? `, +${reports.length - 5} more` : '';
    throw new ConflictException(
      `Can't remove the Manager role: ${reports.length} ${reports.length === 1 ? 'person reports' : 'people report'} to this user (${names.join(', ')}${more}). Move them to another manager on the Employee Master first.`,
    );
  }
}
