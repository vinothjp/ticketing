import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ImportResult, asText, errorText, importTemplate, readSheet, rowReader } from '../lib/spreadsheet';
import {
  DEFAULT_LOCATION_RADIUS, LOCATION_COLUMNS, LOCATION_IMPORT_NOTES, LocationSheetRow,
  locationProblem, parseCoordinate, splitPair,
} from './client-location-sheet';
import type { LocationDto } from './dto/client-location.dto';

/** The fields a location is shown with. */
const SELECT = {
  id: true, name: true, address: true, latitude: true, longitude: true, radiusMeters: true, sortOrder: true,
} as const;

/**
 * A client's locations (client request): its sites, with coordinates, for the
 * attendance customer-visit check that comes later. Several per client, none
 * required; the name is unique per client ignoring case, which is what the
 * import matches on.
 */
@Injectable()
export class ClientLocationsService {
  constructor(private prisma: PrismaService) {}

  private async owned(companyId: string, clientId: string) {
    const company = await this.prisma.customerCompany.findFirst({ where: { id: companyId, clientId }, select: { id: true } });
    if (!company) throw new NotFoundException('Client not found');
    return company;
  }

  async list(companyId: string, clientId: string) {
    await this.owned(companyId, clientId);
    return this.prisma.customerLocation.findMany({
      where: { customerCompanyId: companyId },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: SELECT,
    });
  }

  /**
   * Replace the client's list with the one sent, keeping ids: a row with an id
   * of this client is updated, one without is added, and any not sent is
   * removed. Order is the order sent. All in one transaction.
   */
  async replace(companyId: string, clientId: string, actorId: string, rows: LocationDto[]) {
    await this.owned(companyId, clientId);
    const seen = new Set<string>();
    rows.forEach((r, i) => {
      const name = r.name?.trim();
      if (!name) throw new BadRequestException(`Location ${i + 1}: give it a name`);
      const key = name.toLowerCase();
      if (seen.has(key)) throw new BadRequestException(`Two locations are called "${name}" — give each its own name`);
      seen.add(key);
      const problem = locationProblem(r.latitude, r.longitude, r.radiusMeters ?? DEFAULT_LOCATION_RADIUS);
      if (problem) throw new BadRequestException(`${name}: ${problem}`);
    });

    const existing = await this.prisma.customerLocation.findMany({ where: { customerCompanyId: companyId }, select: { id: true } });
    const mine = new Set(existing.map((e) => e.id));
    const kept = new Set(rows.map((r) => r.id).filter((id): id is string => !!id && mine.has(id)));

    await this.prisma.$transaction([
      this.prisma.customerLocation.deleteMany({ where: { customerCompanyId: companyId, id: { notIn: [...kept] } } }),
      ...rows.map((r, i) => {
        const data = {
          name: r.name.trim(),
          address: r.address?.trim() || null,
          latitude: r.latitude,
          longitude: r.longitude,
          radiusMeters: r.radiusMeters ?? DEFAULT_LOCATION_RADIUS,
          sortOrder: i,
          updatedBy: actorId,
        };
        return r.id && kept.has(r.id)
          ? this.prisma.customerLocation.update({ where: { id: r.id }, data })
          : this.prisma.customerLocation.create({ data: { ...data, clientId, customerCompanyId: companyId, createdBy: actorId } });
      }),
    ]);
    return this.list(companyId, clientId);
  }

  /** Every location of the tenant's clients — the Clients export's Locations sheet. */
  async sheetRows(clientId: string): Promise<LocationSheetRow[]> {
    const rows = await this.prisma.customerLocation.findMany({
      where: { clientId },
      orderBy: [{ customerCompany: { name: 'asc' } }, { sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { ...SELECT, customerCompany: { select: { name: true, companyCode: true } } },
    });
    return rows.map((r) => ({
      companyCode: r.customerCompany.companyCode, clientName: r.customerCompany.name, name: r.name,
      address: r.address, latitude: r.latitude, longitude: r.longitude, radiusMeters: r.radiusMeters,
    }));
  }

  importTemplate() {
    return importTemplate('Locations', LOCATION_COLUMNS, LOCATION_IMPORT_NOTES);
  }

  /**
   * Adds and updates locations from a sheet, every client at once. Reads a sheet
   * called Locations when there is one (so the Clients export imports as it is),
   * else the first. Rows run serially, so two rows naming one new location see
   * each other.
   */
  async importSheet(clientId: string, actorId: string, file?: Express.Multer.File): Promise<ImportResult> {
    const records = readSheet(file, 'Locations');
    const result: ImportResult = { created: 0, updated: 0, skipped: 0, errors: [], notes: [] };
    const col = (header: string) => LOCATION_COLUMNS.find((c) => c.header === header)!;
    const COLS = {
      code: col('Company code'), name: col('Location name'), address: col('Address'),
      lat: col('Latitude'), lng: col('Longitude'), radius: col('Radius (m)'),
    };

    const companies = await this.prisma.customerCompany.findMany({
      where: { clientId, companyCode: { not: null } },
      select: { id: true, companyCode: true },
    });
    const byCode = new Map(companies.map((c) => [c.companyCode!.trim().toLowerCase(), c.id]));

    for (const [i, record] of records.entries()) {
      const line = i + 2;
      try {
        if (!Object.values(record).some((v) => asText(v))) continue;
        const read = rowReader(record);
        const code = asText(read(COLS.code));
        if (!code) throw new BadRequestException('Company code is required');
        const companyId = byCode.get(code.toLowerCase());
        if (!companyId) throw new BadRequestException(`No client has Company code "${code}"`);
        const name = asText(read(COLS.name));
        if (!name) throw new BadRequestException('Location name is required');
        const address = asText(read(COLS.address));

        let lat = parseCoordinate(read(COLS.lat));
        let lng = parseCoordinate(read(COLS.lng));
        if (lng === null) {
          const pair = splitPair(read(COLS.lat));
          if (pair) [lat, lng] = pair;
        }
        if (lat !== null && Number.isNaN(lat)) throw new BadRequestException(`Latitude "${asText(read(COLS.lat))}" is not a number`);
        if (lng !== null && Number.isNaN(lng)) throw new BadRequestException(`Longitude "${asText(read(COLS.lng))}" is not a number`);
        const radiusText = asText(read(COLS.radius));
        const radius = radiusText ? Number(radiusText) : null;

        const current = await this.prisma.customerLocation.findFirst({
          where: { customerCompanyId: companyId, name: { equals: name, mode: 'insensitive' } },
        });
        if (current) {
          const next = {
            latitude: lat ?? current.latitude,
            longitude: lng ?? current.longitude,
            radiusMeters: radius ?? current.radiusMeters,
          };
          const problem = locationProblem(next.latitude, next.longitude, next.radiusMeters);
          if (problem) throw new BadRequestException(problem);
          const changed = next.latitude !== current.latitude || next.longitude !== current.longitude
            || next.radiusMeters !== current.radiusMeters || (!!address && address !== current.address);
          if (changed) {
            await this.prisma.customerLocation.update({
              where: { id: current.id },
              data: { ...next, ...(address ? { address } : {}), updatedBy: actorId },
            });
          }
          result.updated += 1;
        } else {
          if (lat === null || lng === null) throw new BadRequestException('Latitude and Longitude are required for a new location');
          const radiusMeters = radius ?? DEFAULT_LOCATION_RADIUS;
          const problem = locationProblem(lat, lng, radiusMeters);
          if (problem) throw new BadRequestException(problem);
          const count = await this.prisma.customerLocation.count({ where: { customerCompanyId: companyId } });
          await this.prisma.customerLocation.create({
            data: {
              clientId, customerCompanyId: companyId, name, address: address || null,
              latitude: lat, longitude: lng, radiusMeters, sortOrder: count, createdBy: actorId, updatedBy: actorId,
            },
          });
          result.created += 1;
        }
      } catch (e) {
        result.skipped += 1;
        result.errors.push({ row: line, message: errorText(e) });
      }
    }
    return result;
  }
}
