import { Injectable, NotFoundException, ConflictException, ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateRoleDto } from './dto/create-role.dto';

/** Names a tenant role may not take: SuperAdmin is the platform role, Admin is the tenant's own seeded one. Compared
 *  ignoring case and spaces, so " superadmin" can't stand in for it on a screen. (audit 2026-12-21) */
const RESERVED_ROLE_NAMES = ['superadmin', 'admin'];
const reserved = (name?: string) => !!name && RESERVED_ROLE_NAMES.includes(name.replace(/\s+/g, '').toLowerCase());

@Injectable()
export class RolesService {
  constructor(private prisma: PrismaService) {}

  findAll(clientId: string) {
    return this.prisma.role.findMany({
      where: { clientId },
      include: { _count: { select: { userRoles: true } } },
    });
  }

  async findOne(id: string, clientId: string) {
    const role = await this.prisma.role.findFirst({ where: { id, clientId } });
    if (!role) throw new NotFoundException('Role not found');
    return role;
  }

  async create(dto: CreateRoleDto, clientId: string, actorId: string) {
    if (reserved(dto.name)) throw new ForbiddenException(`"${dto.name}" is a reserved role name`);
    const existing = await this.prisma.role.findFirst({ where: { clientId, name: dto.name } });
    if (existing) throw new ConflictException('Role name already exists');
    return this.prisma.role.create({ data: { ...dto, clientId, createdBy: actorId, updatedBy: actorId } });
  }

  async update(id: string, dto: Partial<CreateRoleDto>, clientId: string, actorId: string) {
    const role = await this.findOne(id, clientId);
    if (role.name === 'Admin' && dto.name && dto.name !== 'Admin') {
      throw new ForbiddenException('The Admin role cannot be renamed');
    }
    if (dto.name && dto.name !== role.name && reserved(dto.name)) {
      throw new ForbiddenException(`"${dto.name}" is a reserved role name`);
    }
    return this.prisma.role.update({ where: { id }, data: { ...dto, updatedBy: actorId } });
  }

  async remove(id: string, clientId: string) {
    const role = await this.findOne(id, clientId);
    if (role.name === 'Admin') {
      throw new ForbiddenException('The Admin role cannot be deleted');
    }
    await this.prisma.role.delete({ where: { id } });
    return { message: 'Role deleted' };
  }
}
