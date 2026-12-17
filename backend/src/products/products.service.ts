import { Injectable, NotFoundException, ConflictException, BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateProductDto, UpdateProductDto, CreateModuleDto, UpdateModuleDto, AddConsultantDto,
} from './dto/product.dto';
import { type AgentPicker, type IssueType } from '../tickets/auto-assign';
import {
  asText, errorText, exportSheet, importTemplate, readSheet, rowReader, type ImportResult,
} from '../lib/spreadsheet';
import { staffMatcher } from '../lib/staff-lookup';
import { NO_MODULE_CELLS, PRIMARY_MARK } from '../customer-companies/client-sheet';
import {
  PRODUCT_CONSULTANT_COLUMNS, PRODUCT_CONSULTANT_IMPORT_NOTES, type ProductConsultantSheetRow,
} from './product-consultant-sheet';

const PRODUCT_INCLUDE = {
  techConsultants: { orderBy: { sortOrder: 'asc' } },
  consultants: { include: { user: { select: { id: true, username: true, name: true } } } },
  modules: {
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    include: { consultants: { include: { user: { select: { id: true, username: true, name: true } } } } },
  },
} satisfies Prisma.ProductInclude;

/** The Others column holds every track that is neither Technical nor Functional. */
const trackWhere = (track: IssueType) =>
  track === 'OTHERS' ? { notIn: ['TECHNICAL', 'FUNCTIONAL'] } : track;

@Injectable()
export class ProductsService {
  constructor(private prisma: PrismaService) {}

  list(clientId: string) {
    return this.prisma.product.findMany({
      where: { clientId },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: PRODUCT_INCLUDE,
    });
  }

  async getOne(id: string, clientId: string) {
    const p = await this.prisma.product.findFirst({ where: { id, clientId }, include: PRODUCT_INCLUDE });
    if (!p) throw new NotFoundException('Product not found');
    return p;
  }

  private async ownedProduct(id: string, clientId: string) {
    const p = await this.prisma.product.findFirst({ where: { id, clientId } });
    if (!p) throw new NotFoundException('Product not found');
    return p;
  }
  private async ownedModule(moduleId: string, clientId: string) {
    const m = await this.prisma.productModule.findFirst({ where: { id: moduleId, product: { clientId } } });
    if (!m) throw new NotFoundException('Module not found');
    return m;
  }

  async createProduct(dto: CreateProductDto, clientId: string) {
    const dup = await this.prisma.product.findFirst({ where: { clientId, name: dto.name.trim() } });
    if (dup) throw new ConflictException('A product with this name already exists');
    const count = await this.prisma.product.count({ where: { clientId } });
    return this.prisma.product.create({
      data: {
        clientId, name: dto.name.trim(), code: dto.code.trim(),
        description: dto.description?.trim() || null,
        imageUrl: dto.imageUrl || null,
        tracks: dto.tracks ?? [], sortOrder: count,
        consultantMode: dto.consultantMode ?? 'PRODUCT',
      },
    });
  }

  async updateProduct(id: string, dto: UpdateProductDto, clientId: string) {
    await this.ownedProduct(id, clientId);
    // Dropping a product-level track removes any agents listed under it.
    if (dto.tracks) {
      await this.prisma.productConsultant.deleteMany({ where: { productId: id, track: { notIn: dto.tracks } } });
    }
    return this.prisma.product.update({
      where: { id },
      data: {
        name: dto.name?.trim(), code: dto.code?.trim(),
        ...(dto.description !== undefined ? { description: dto.description.trim() || null } : {}),
        ...(dto.imageUrl !== undefined ? { imageUrl: dto.imageUrl || null } : {}),
        ...(dto.tracks !== undefined ? { tracks: dto.tracks } : {}),
        isActive: dto.isActive,
      },
    });
  }

  async removeProduct(id: string, clientId: string) {
    await this.ownedProduct(id, clientId);
    await this.prisma.product.delete({ where: { id } });
    return { message: 'Product deleted' };
  }

  async addModule(productId: string, dto: CreateModuleDto, clientId: string) {
    await this.ownedProduct(productId, clientId);
    if (!dto.name.trim()) throw new BadRequestException('Module name is required');
    const count = await this.prisma.productModule.count({ where: { productId } });
    return this.prisma.productModule.create({ data: { productId, name: dto.name.trim(), tracks: dto.tracks ?? [], sortOrder: count } });
  }

  async updateModule(moduleId: string, dto: UpdateModuleDto, clientId: string) {
    await this.ownedModule(moduleId, clientId);
    // @IsNotEmpty passes '   ', which the trim below would store as a blank name.
    if (dto.name !== undefined && !dto.name.trim()) throw new BadRequestException('Module name is required');
    if (dto.tracks) {
      await this.prisma.moduleConsultant.deleteMany({ where: { moduleId, track: { notIn: dto.tracks } } });
    }
    return this.prisma.productModule.update({
      where: { id: moduleId },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.tracks !== undefined ? { tracks: dto.tracks } : {}),
      },
    });
  }

  async removeModule(moduleId: string, clientId: string) {
    await this.ownedModule(moduleId, clientId);
    await this.prisma.productModule.delete({ where: { id: moduleId } });
    return { message: 'Module deleted' };
  }

  // ---- technical assistance categories ----

  /**
   * Which Technical Assistance Categories apply to the product, and each one's
   * technical consultants (whole-product, whatever its modules). A category
   * dropped here takes its consultants with it, the clients' too.
   */
  async setTechAssistance(id: string, categories: { category: string; userIds: string[] }[], clientId: string) {
    await this.ownedProduct(id, clientId);
    const names = categories.map((c) => c.category);
    if (new Set(names).size !== names.length) throw new BadRequestException('A category was listed twice');
    const known = await this.prisma.picklistOption.findMany({
      where: { clientId, listKey: 'technicalAssistanceCategory', value: { in: names } },
      select: { value: true },
    });
    if (known.length !== names.length) throw new BadRequestException('Unknown technical assistance category');
    const userIds = [...new Set(categories.flatMap((c) => c.userIds))];
    const staff = await this.prisma.user.count({ where: { id: { in: userIds }, clientId, customerCompanyId: null } });
    if (staff !== userIds.length) throw new BadRequestException('A technical consultant must be a staff user');
    await this.prisma.$transaction([
      this.prisma.productTechConsultant.deleteMany({ where: { productId: id } }),
      this.prisma.customerTechConsultant.deleteMany({ where: { clientId, productId: id, category: { notIn: names } } }),
      this.prisma.productTechConsultant.createMany({
        data: categories.flatMap((c) =>
          [...new Set(c.userIds)].map((userId, sortOrder) => ({ productId: id, category: c.category, userId, sortOrder }))),
      }),
      this.prisma.product.update({ where: { id }, data: { techCategories: names } }),
    ]);
    return this.getOne(id, clientId);
  }

  // ---- module-level agents ----

  async addConsultant(moduleId: string, dto: AddConsultantDto, clientId: string) {
    const mod = await this.ownedModule(moduleId, clientId);
    this.assertMode(await this.ownedProduct(mod.productId, clientId), 'MODULES');
    const staff = await this.prisma.user.findFirst({ where: { id: dto.userId, clientId } });
    if (!staff) throw new NotFoundException('User not found');
    const existing = await this.prisma.moduleConsultant.findMany({ where: { moduleId, track: dto.track } });
    if (existing.some((c) => c.userId === dto.userId)) {
      throw new ConflictException(`${staff.username} is already in this list`);
    }
    // The grid has no separate "add track" step — registering an agent adds the track.
    if (!mod.tracks.includes(dto.track)) {
      await this.prisma.productModule.update({ where: { id: moduleId }, data: { tracks: { push: dto.track } } });
    }
    return this.prisma.moduleConsultant.create({
      data: { moduleId, track: dto.track, userId: dto.userId, isPrimary: existing.length === 0, sortOrder: existing.length },
    });
  }

  async removeConsultant(moduleId: string, consultantId: string, clientId: string) {
    await this.ownedModule(moduleId, clientId);
    const row = await this.prisma.moduleConsultant.findFirst({ where: { id: consultantId, moduleId } });
    if (!row) throw new NotFoundException('Consultant not found');
    await this.prisma.moduleConsultant.delete({ where: { id: consultantId } });
    if (row.isPrimary) {
      const next = await this.prisma.moduleConsultant.findFirst({ where: { moduleId, track: row.track }, orderBy: { sortOrder: 'asc' } });
      if (next) await this.prisma.moduleConsultant.update({ where: { id: next.id }, data: { isPrimary: true } });
    }
    return { message: 'Consultant removed' };
  }

  async setPrimary(moduleId: string, consultantId: string, clientId: string) {
    await this.ownedModule(moduleId, clientId);
    const row = await this.prisma.moduleConsultant.findFirst({ where: { id: consultantId, moduleId } });
    if (!row) throw new NotFoundException('Consultant not found');
    await this.prisma.$transaction([
      this.prisma.moduleConsultant.updateMany({ where: { moduleId, track: row.track }, data: { isPrimary: false } }),
      this.prisma.moduleConsultant.update({ where: { id: consultantId }, data: { isPrimary: true } }),
    ]);
    return { message: 'Primary updated' };
  }

  // ---- product-level agents (no module) ----

  async addProductConsultant(productId: string, dto: AddConsultantDto, clientId: string) {
    const product = await this.ownedProduct(productId, clientId);
    this.assertMode(product, 'PRODUCT');
    const staff = await this.prisma.user.findFirst({ where: { id: dto.userId, clientId } });
    if (!staff) throw new NotFoundException('User not found');
    const existing = await this.prisma.productConsultant.findMany({ where: { productId, track: dto.track } });
    if (existing.some((c) => c.userId === dto.userId)) {
      throw new ConflictException(`${staff.username} is already in this list`);
    }
    if (!product.tracks.includes(dto.track)) {
      await this.prisma.product.update({ where: { id: productId }, data: { tracks: { push: dto.track } } });
    }
    return this.prisma.productConsultant.create({
      data: { productId, track: dto.track, userId: dto.userId, isPrimary: existing.length === 0, sortOrder: existing.length },
    });
  }

  async removeProductConsultant(productId: string, consultantId: string, clientId: string) {
    await this.ownedProduct(productId, clientId);
    const row = await this.prisma.productConsultant.findFirst({ where: { id: consultantId, productId } });
    if (!row) throw new NotFoundException('Consultant not found');
    await this.prisma.productConsultant.delete({ where: { id: consultantId } });
    if (row.isPrimary) {
      const next = await this.prisma.productConsultant.findFirst({ where: { productId, track: row.track }, orderBy: { sortOrder: 'asc' } });
      if (next) await this.prisma.productConsultant.update({ where: { id: next.id }, data: { isPrimary: true } });
    }
    return { message: 'Consultant removed' };
  }

  async setProductPrimary(productId: string, consultantId: string, clientId: string) {
    await this.ownedProduct(productId, clientId);
    const row = await this.prisma.productConsultant.findFirst({ where: { id: consultantId, productId } });
    if (!row) throw new NotFoundException('Consultant not found');
    await this.prisma.$transaction([
      this.prisma.productConsultant.updateMany({ where: { productId, track: row.track }, data: { isPrimary: false } }),
      this.prisma.productConsultant.update({ where: { id: consultantId }, data: { isPrimary: true } }),
    ]);
    return { message: 'Primary updated' };
  }

  /**
   * Auto-routing's Products-screen step for a module + issue type. The query's
   * `isPrimary desc, sortOrder asc` order is the priority order `pick` breaks
   * ties on; `pick` (built once per routing pass in `TicketsService`) chooses the
   * least-loaded agent below the organization's max.
   */
  async resolveConsultant(clientId: string, moduleId: string, track: IssueType, pick: AgentPicker): Promise<string | null> {
    const agents = await this.prisma.moduleConsultant.findMany({
      where: { moduleId, track: trackWhere(track), module: { product: { clientId } } },
      orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }],
    });
    return pick(agents.map((a) => a.userId));
  }

  /** The same step for a product assigned as a whole (`consultantMode` PRODUCT). */
  async resolveProductConsultant(clientId: string, productId: string, track: IssueType, pick: AgentPicker): Promise<string | null> {
    const agents = await this.prisma.productConsultant.findMany({
      where: { productId, track: trackWhere(track), product: { clientId } },
      orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }],
    });
    return pick(agents.map((a) => a.userId));
  }

  /**
   * The "Assign consultants" switch (Whole product ⇄ Modules). Only one mode's
   * consultants may exist (client request), so switching deletes the other
   * mode's — on the Products screen and on every client's product page — and
   * those people are free to be picked again in the new layout. Re-picking the
   * current mode changes nothing.
   */
  async setConsultantMode(id: string, mode: 'PRODUCT' | 'MODULES', clientId: string) {
    const product = await this.ownedProduct(id, clientId);
    if (product.consultantMode === mode) return { mode, removed: { product: 0, clients: 0 } };
    const [productRows, clientRows] = await this.prisma.$transaction(async (tx) => {
      const own = mode === 'MODULES'
        ? await tx.productConsultant.deleteMany({ where: { productId: id } })
        : await tx.moduleConsultant.deleteMany({ where: { module: { productId: id } } });
      const clients = await tx.customerConsultant.deleteMany({
        where: { clientId, productId: id, moduleId: mode === 'MODULES' ? null : { not: null } },
      });
      await tx.product.update({ where: { id }, data: { consultantMode: mode } });
      return [own.count, clients.count];
    });
    return { mode, removed: { product: productRows, clients: clientRows } };
  }

  // ---- consultants as a sheet (Products screen: Download template · Import · Export) ----

  consultantTemplate() {
    return importTemplate('Consultants', PRODUCT_CONSULTANT_COLUMNS, PRODUCT_CONSULTANT_IMPORT_NOTES);
  }

  /**
   * Every product, one row per module for a product assigned per module, with
   * each track's people in priority order. A product or module with nobody yet
   * still gets its row, so the export doubles as a pre-filled template.
   */
  async exportConsultants(clientId: string) {
    const products = await this.list(clientId);
    const person = (c: { user: { name: string | null; username: string } }) => c.user.name || c.user.username;
    const column = (agents: { track: string; isPrimary: boolean; sortOrder: number; user: { name: string | null; username: string } }[], track: string) =>
      agents
        .filter((a) => (track === 'OTHERS' ? a.track !== 'TECHNICAL' && a.track !== 'FUNCTIONAL' : a.track === track))
        .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.sortOrder - b.sortOrder)
        .map(person)
        .join(', ');
    const rows: ProductConsultantSheetRow[] = [];
    for (const p of products) {
      const groups = p.consultantMode === 'MODULES'
        ? p.modules.map((m) => ({ module: m.name, agents: m.consultants }))
        : [{ module: '', agents: p.consultants }];
      for (const g of groups) {
        rows.push({
          product: p.name, module: g.module,
          technical: column(g.agents, 'TECHNICAL'), functional: column(g.agents, 'FUNCTIONAL'), others: column(g.agents, 'OTHERS'),
        });
      }
    }
    return exportSheet('Consultants', PRODUCT_CONSULTANT_COLUMNS, rows);
  }

  /**
   * Sets the Products screen's consultants from a sheet — the pool the Client
   * consultants import then picks from. Each filled track cell replaces that
   * list with the names given, in order, the first (or the one marked
   * "(primary)") primary; a blank cell is left alone. Any active staff member
   * may be named. A name that can't be used is skipped and listed; a cell none
   * of whose names can be used is left as it was. The product's consultant mode
   * is held to, as on the screen.
   */
  async importConsultants(clientId: string, file?: Express.Multer.File): Promise<ImportResult> {
    const records = readSheet(file, 'Consultants');
    const result: ImportResult = { created: 0, updated: 0, skipped: 0, errors: [] };
    const col = (h: string) => PRODUCT_CONSULTANT_COLUMNS.find((c) => c.header === h)!;
    const matchStaff = await staffMatcher(this.prisma, clientId);
    const products = await this.prisma.product.findMany({
      where: { clientId },
      select: { id: true, name: true, code: true, consultantMode: true, tracks: true, modules: { select: { id: true, name: true, tracks: true } } },
    });
    // A cell's people in priority order, as stored now — a cell the sheet repeats
    // unchanged is not rewritten, so exporting and importing back writes nothing.
    const order = { orderBy: [{ isPrimary: 'desc' as const }, { sortOrder: 'asc' as const }], select: { userId: true } };
    const TRACKS = [
      { header: 'Technical', track: 'TECHNICAL' },
      { header: 'Functional', track: 'FUNCTIONAL' },
      { header: 'Others', track: 'OTHERS' },
    ] as const;

    for (const [i, record] of records.entries()) {
      const line = i + 2;
      try {
        if (!Object.values(record).some((v) => asText(v))) continue;
        const read = rowReader(record);
        const cell = (h: string) => asText(read(col(h)));

        const productText = cell('Product');
        if (!productText) throw new BadRequestException('Product is required');
        // By name first, then code — two products may share a code.
        const want = productText.toLowerCase();
        const byName = products.filter((p) => p.name.trim().toLowerCase() === want);
        const hits = byName.length ? byName : products.filter((p) => p.code?.trim().toLowerCase() === want);
        if (!hits.length) throw new BadRequestException(`Product "${productText}" is not on the Products screen`);
        if (hits.length > 1) throw new BadRequestException(`More than one product is named "${productText}" — use its code`);
        const product = hits[0];

        const moduleText = cell('Module');
        const noModule = !moduleText || NO_MODULE_CELLS.includes(moduleText.toLowerCase());
        let mod: (typeof product.modules)[number] | null = null;
        if (product.consultantMode === 'MODULES') {
          if (noModule) throw new BadRequestException(`${product.name} assigns consultants per module — fill the Module`);
          const mods = product.modules.filter((m) => m.name.trim().toLowerCase() === moduleText.toLowerCase());
          if (!mods.length) throw new BadRequestException(`Module "${moduleText}" is not a module of ${product.name}`);
          if (mods.length > 1) throw new BadRequestException(`${product.name} has more than one module named "${moduleText}"`);
          mod = mods[0];
        } else if (!noModule) {
          throw new BadRequestException(`${product.name} assigns consultants to the whole product — leave the Module blank`);
        }

        const notes: string[] = [];
        let changed = false;
        for (const t of TRACKS) {
          const text = cell(t.header);
          if (!text) continue;
          const ids: string[] = [];
          let primary: string | null = null;
          for (const raw of text.split(',').map((n) => n.trim()).filter(Boolean)) {
            const marked = PRIMARY_MARK.test(raw);
            const name = raw.replace(PRIMARY_MARK, '').trim();
            const m = matchStaff(name);
            if (!m.id) { notes.push(`${t.header}: "${name}" skipped — ${m.problem}`); continue; }
            if (!ids.includes(m.id)) ids.push(m.id);
            if (marked && !primary) primary = m.id;
          }
          if (!ids.length) {
            notes.push(`${t.header}: no name could be used, so that list was left as it was`);
            continue;
          }
          const ordered = primary ? [primary, ...ids.filter((id) => id !== primary)] : ids;
          // The cell as the screen's grid addresses it: Others is every track
          // that is neither Technical nor Functional.
          const track = t.track === 'OTHERS' ? { notIn: ['TECHNICAL', 'FUNCTIONAL'] } : t.track;
          const row = (userId: string, n: number) => ({ track: t.track, userId, isPrimary: n === 0, sortOrder: n });
          const current = mod
            ? await this.prisma.moduleConsultant.findMany({ where: { moduleId: mod.id, track }, ...order })
            : await this.prisma.productConsultant.findMany({ where: { productId: product.id, track }, ...order });
          if (current.map((c) => c.userId).join() === ordered.join()) continue;
          if (mod) {
            await this.prisma.$transaction([
              this.prisma.moduleConsultant.deleteMany({ where: { moduleId: mod.id, track } }),
              this.prisma.moduleConsultant.createMany({ data: ordered.map((u, n) => ({ moduleId: mod.id, ...row(u, n) })) }),
              // Registering an agent adds the track, as on the screen.
              ...(mod.tracks.includes(t.track) ? [] : [this.prisma.productModule.update({ where: { id: mod.id }, data: { tracks: { push: t.track } } })]),
            ]);
            if (!mod.tracks.includes(t.track)) mod.tracks.push(t.track);
          } else {
            await this.prisma.$transaction([
              this.prisma.productConsultant.deleteMany({ where: { productId: product.id, track } }),
              this.prisma.productConsultant.createMany({ data: ordered.map((u, n) => ({ productId: product.id, ...row(u, n) })) }),
              ...(product.tracks.includes(t.track) ? [] : [this.prisma.product.update({ where: { id: product.id }, data: { tracks: { push: t.track } } })]),
            ]);
            if (!product.tracks.includes(t.track)) product.tracks.push(t.track);
          }
          changed = true;
        }
        if (changed) result.updated += 1;
        else result.skipped += 1;
        for (const message of notes) result.errors.push({ row: line, message });
      } catch (e) {
        result.skipped += 1;
        result.errors.push({ row: line, message: errorText(e) });
      }
    }
    return result;
  }

  private assertMode(product: { consultantMode: string }, mode: 'PRODUCT' | 'MODULES') {
    if (product.consultantMode !== mode) {
      throw new BadRequestException(
        mode === 'MODULES'
          ? 'This product assigns consultants to the whole product — switch it to Modules first'
          : 'This product assigns consultants per module — switch it to Whole product first',
      );
    }
  }
}
