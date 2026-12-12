import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ChangeRequestsService } from './change-requests.service';
import { CrOptionsService } from './cr-options.service';
import { CrNotifyService } from './cr-notify.service';
import { DEFECT_REOPENED, logCrActivity, reopensBy } from './cr-activity';
import { crTaskAssignees } from './cr-product';
import { stageIndex } from './change-stage';
import type {
  CustomerUatDefectDto, CustomerUatScenarioDto, ProviderUatDefectDto, ProviderUatScenarioDto, UatTimeDto,
} from './dto/change-request.dto';

/** Who owns a UAT scenario (client request): Admin or the CR's functional agent. */
const SCENARIO_OWNERS = ['ADMIN', 'AGENT'] as const;

type Actor = { id: string; username?: string; roles?: string[] };
type CustomerActor = { id: string; clientId: string; customerCompanyId: string };
type CrState = { id: string; clientId: string; stage: string | null; billing: string | null; uatStartedAt: Date | null; uatClosedAt: Date | null; functionalAgentUserId: string | null };

const DEFECT_STATUS_LIST = 'defect_status';
const defectCode = (n: number) => `D-${String(n).padStart(3, '0')}`;
/** A solved defect (client request: Open · In progress · Fixed — Retest and Closed were dropped). */
const isFixed = (status: string) => status.trim().toLowerCase() === 'fixed';
/** What a scenario row is written from — the provider's fields or the customer's verdict. */
type ScenarioFields = {
  scenario?: string; startAt?: string | null; endAt?: string | null; clientRepresentative?: string | null;
  status?: string | null; clientRemarks?: string | null; ownership?: string | null;
};

const CR_SELECT = { id: true, clientId: true, stage: true, billing: true, uatStartedAt: true, uatClosedAt: true, functionalAgentUserId: true } as const;

/**
 * UAT, run by the customer (client request; it replaced the old UAT fields).
 * The customer kicks it off, records the scenarios they test, raises defects
 * against them and closes it. The provider adds its remarks, assigns and works
 * the defects and logs time on them. Both sides are open from Implementation
 * until UAT closure (client request): closure needs every scenario passed and
 * every defect fixed, moves the change to Release and locks UAT for good.
 */
@Injectable()
export class CrUatService {
  constructor(
    private prisma: PrismaService,
    private crs: ChangeRequestsService,
    private options: CrOptionsService,
    private notify: CrNotifyService,
  ) {}

  // ---- shared -----------------------------------------------------------------

  /**
   * UAT is open — to the customer and the provider alike — from Implementation
   * until UAT closure (client request): once closed (the change has moved on to
   * Release) nobody edits a scenario, a defect or its time again.
   */
  private uatEditable(cr: Pick<CrState, 'stage' | 'uatClosedAt'>) {
    const at = stageIndex(cr.stage);
    return !cr.uatClosedAt && at >= stageIndex('Implementation') && at <= stageIndex('UAT');
  }

  private assertEditable(cr: CrState) {
    if (this.uatEditable(cr)) return;
    if (cr.stage === 'Close') throw new BadRequestException('The change request is closed');
    if (cr.uatClosedAt || stageIndex(cr.stage) > stageIndex('UAT')) throw new BadRequestException('UAT is closed — it can no longer be changed');
    throw new BadRequestException('UAT opens once the change reaches Implementation');
  }

  /** What still stands in the way of UAT closure: every scenario passed, every defect fixed (client request). */
  private closureBlockers(scenarios: { seq: number; status: string | null }[], defects: { defectNumber: number; status: string }[]) {
    const out: string[] = [];
    if (!scenarios.length) out.push('There are no scenarios to test');
    const notPassed = scenarios.filter((s) => s.status !== 'PASS').map((s) => s.seq);
    if (notPassed.length) out.push(`${notPassed.length === 1 ? 'Scenario' : 'Scenarios'} ${notPassed.join(', ')} not passed`);
    const open = defects.filter((d) => !isFixed(d.status)).map((d) => defectCode(d.defectNumber));
    if (open.length) out.push(`${open.length === 1 ? 'Defect' : 'Defects'} ${open.join(', ')} not fixed`);
    return out;
  }

  private assertStarted(cr: CrState) {
    this.assertEditable(cr);
    if (!cr.uatStartedAt) throw new BadRequestException('UAT has not been kicked off yet');
  }

  private async nameOf(userId: string) {
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { name: true, username: true } });
    return u?.name?.trim() || u?.username || null;
  }

  private async defectStatuses(clientId: string) {
    await this.options.ensureDefaults(clientId);
    return this.prisma.changeRequestOption.findMany({
      where: { clientId, listKey: DEFECT_STATUS_LIST, isActive: true },
      orderBy: { sortOrder: 'asc' }, select: { value: true },
    });
  }

  private parseWhen(v: string | null | undefined, label: string) {
    if (v === undefined) return undefined;
    if (v === null || v === '') return null;
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) throw new BadRequestException(`${label} is not a valid date and time`);
    return d;
  }

  /** Everything the two grids show — one read for either side. */
  async view(crId: string) {
    const cr = await this.prisma.changeRequest.findUnique({
      where: { id: crId },
      select: { ...CR_SELECT, uatStartedByName: true, uatClosedByName: true },
    });
    if (!cr) throw new NotFoundException('Change request not found');
    const [scenarios, defects] = await Promise.all([
      this.prisma.changeRequestUatScenario.findMany({ where: { changeRequestId: crId }, orderBy: { seq: 'asc' } }),
      this.prisma.changeRequestUatDefect.findMany({
        where: { changeRequestId: crId }, orderBy: { defectNumber: 'asc' },
        include: { timeLogs: { orderBy: { createdAt: 'asc' } } },
      }),
    ]);
    const ids = [...new Set(defects.map((d) => d.assigneeUserId).filter((x): x is string => !!x))];
    const users = ids.length ? await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, username: true } }) : [];
    const name = new Map(users.map((u) => [u.id, u.name?.trim() || u.username]));
    const seqOf = new Map(scenarios.map((s) => [s.id, s.seq]));
    const reopens = await reopensBy(this.prisma, crId, DEFECT_REOPENED, 'defectId');
    return {
      startedAt: cr.uatStartedAt, startedByName: cr.uatStartedByName,
      closedAt: cr.uatClosedAt, closedByName: cr.uatClosedByName,
      editable: this.uatEditable(cr),
      // Kept for the screens: both sides now open and lock together.
      providerEditable: this.uatEditable(cr),
      closureBlockers: this.closureBlockers(scenarios, defects),
      scenarios,
      defects: defects.map(({ timeLogs, ...d }) => ({
        ...d,
        scenarioSeq: d.scenarioId ? seqOf.get(d.scenarioId) ?? null : null,
        assigneeName: d.assigneeUserId ? name.get(d.assigneeUserId) ?? null : null,
        timeSpent: Math.round(timeLogs.reduce((n, t) => n + Number(t.hours), 0) * 100) / 100,
        timeLogs: timeLogs.map((t) => ({ ...t, hours: Number(t.hours) })),
        reopens: reopens.get(d.id) ?? [],
      })),
    };
  }

  // ---- the customer's side ------------------------------------------------------

  private async customerCr(crId: string, actor: CustomerActor): Promise<CrState> {
    const cr = await this.prisma.changeRequest.findFirst({
      where: { id: crId, clientId: actor.clientId, customerCompanyId: actor.customerCompanyId },
      select: CR_SELECT,
    });
    if (!cr) throw new NotFoundException('Change request not found');
    return cr;
  }

  async customerView(crId: string, actor: CustomerActor) {
    await this.customerCr(crId, actor);
    return this.view(crId);
  }

  async kickoff(crId: string, actor: CustomerActor) {
    const cr = await this.customerCr(crId, actor);
    this.assertEditable(cr);
    if (cr.uatStartedAt) throw new BadRequestException('UAT has already been kicked off');
    await this.prisma.changeRequest.update({
      where: { id: crId }, data: { uatStartedAt: new Date(), uatStartedByName: await this.nameOf(actor.id) },
    });
    await logCrActivity(this.prisma, { clientId: actor.clientId, changeRequestId: crId, actorUserId: actor.id, type: 'UAT_STARTED', summary: 'UAT kicked off' });
    this.notify.fire(actor.clientId, 'CR_UAT_STARTED', crId, { actorId: actor.id, bellTitle: 'Customer kicked off UAT' });
    return this.view(crId);
  }

  async closeUat(crId: string, actor: CustomerActor) {
    const cr = await this.customerCr(crId, actor);
    this.assertStarted(cr);
    if (cr.uatClosedAt) throw new BadRequestException('UAT is already closed');
    if (cr.stage !== 'UAT') throw new BadRequestException('UAT closes once the change has reached UAT');
    const [scenarios, defects] = await Promise.all([
      this.prisma.changeRequestUatScenario.findMany({ where: { changeRequestId: crId }, select: { seq: true, status: true }, orderBy: { seq: 'asc' } }),
      this.prisma.changeRequestUatDefect.findMany({ where: { changeRequestId: crId }, select: { defectNumber: true, status: true }, orderBy: { defectNumber: 'asc' } }),
    ]);
    const blockers = this.closureBlockers(scenarios, defects);
    if (blockers.length) throw new BadRequestException(`UAT can't be closed yet: ${blockers.join('; ')}`);
    await this.prisma.changeRequest.update({
      where: { id: crId }, data: { uatClosedAt: new Date(), uatClosedByName: await this.nameOf(actor.id) },
    });
    await logCrActivity(this.prisma, { clientId: actor.clientId, changeRequestId: crId, actorUserId: actor.id, type: 'UAT_CLOSED', summary: 'UAT closed' });
    // Closing UAT ends the stage: on to Release by itself (client request).
    await this.crs.autoAdvance(crId, actor.clientId, 'UAT', 'Release', actor.id, 'UAT closed by the customer');
    this.notify.fire(actor.clientId, 'CR_UAT_CLOSED', crId, { actorId: actor.id, bellTitle: 'Customer closed UAT' });
    return this.view(crId);
  }

  /** The customer's columns of a scenario; a Fail needs their remarks. */
  private scenarioData(dto: ScenarioFields, current?: { status: string | null; clientRemarks: string | null; startAt: Date | null; endAt: Date | null }) {
    const data: Prisma.ChangeRequestUatScenarioUncheckedUpdateInput = {};
    if (dto.scenario !== undefined) {
      if (!dto.scenario.trim()) throw new BadRequestException('Name the scenario');
      data.scenario = dto.scenario.trim();
    }
    const startAt = this.parseWhen(dto.startAt, 'Start');
    const endAt = this.parseWhen(dto.endAt, 'End');
    if (startAt !== undefined) data.startAt = startAt;
    if (endAt !== undefined) data.endAt = endAt;
    if (dto.clientRepresentative !== undefined) data.clientRepresentative = dto.clientRepresentative?.trim() || null;
    if (dto.status !== undefined) data.status = dto.status || null;
    if (dto.clientRemarks !== undefined) data.clientRemarks = dto.clientRemarks?.trim() || null;
    if (dto.ownership !== undefined) data.ownership = dto.ownership?.trim() || null;
    const start = startAt !== undefined ? startAt : current?.startAt ?? null;
    const end = endAt !== undefined ? endAt : current?.endAt ?? null;
    if (start && end && end < start) throw new BadRequestException('The end must be on or after the start');
    const status = dto.status !== undefined ? dto.status || null : current?.status ?? null;
    const remarks = dto.clientRemarks !== undefined ? dto.clientRemarks?.trim() || null : current?.clientRemarks ?? null;
    if (status === 'FAIL' && !remarks) throw new BadRequestException('Add your remarks for a failed scenario');
    return data;
  }

  /** The customer marks a scenario Pass / Fail (with remarks) once UAT is kicked off. */
  async updateScenario(crId: string, scenarioId: string, dto: CustomerUatScenarioDto, actor: CustomerActor) {
    const cr = await this.customerCr(crId, actor);
    this.assertStarted(cr);
    const row = await this.prisma.changeRequestUatScenario.findFirst({ where: { id: scenarioId, changeRequestId: crId } });
    if (!row) throw new NotFoundException('Scenario not found');
    await this.prisma.changeRequestUatScenario.update({
      where: { id: scenarioId }, data: this.scenarioData({ status: dto.status, clientRemarks: dto.clientRemarks }, row),
    });
    return this.view(crId);
  }

  private async assertScenario(crId: string, scenarioId?: string | null) {
    if (!scenarioId) return null;
    const s = await this.prisma.changeRequestUatScenario.findFirst({ where: { id: scenarioId, changeRequestId: crId }, select: { id: true } });
    if (!s) throw new BadRequestException('Pick one of this UAT\'s scenarios');
    return s.id;
  }

  /** Defects are raised by hand, by the customer (a failed scenario raises none). */
  async addDefect(crId: string, dto: CustomerUatDefectDto, actor: CustomerActor) {
    const cr = await this.customerCr(crId, actor);
    this.assertStarted(cr);
    if (!dto.description?.trim()) throw new BadRequestException('Describe the defect');
    const scenarioId = await this.assertScenario(crId, dto.scenarioId);
    const first = (await this.defectStatuses(actor.clientId))[0]?.value ?? 'Open';
    const created = await this.prisma.$transaction(async (tx) => {
      const last = await tx.changeRequestUatDefect.aggregate({ where: { changeRequestId: crId }, _max: { defectNumber: true } });
      return tx.changeRequestUatDefect.create({
        data: {
          clientId: actor.clientId, changeRequestId: crId, defectNumber: (last._max.defectNumber ?? 0) + 1,
          scenarioId, description: dto.description!.trim(), comments: dto.comments?.trim() || null,
          status: first, createdById: actor.id,
        },
      });
    });
    this.notify.fire(actor.clientId, 'CR_DEFECT_RAISED', crId, {
      actorId: actor.id,
      bellTitle: `UAT defect ${defectCode(created.defectNumber)} raised`,
      vars: { ...(await this.defectVars(created.defectNumber, created.description, scenarioId)) },
    });
    return this.view(crId);
  }

  async updateDefectAsCustomer(crId: string, defectId: string, dto: CustomerUatDefectDto, actor: CustomerActor) {
    const cr = await this.customerCr(crId, actor);
    this.assertStarted(cr);
    const row = await this.prisma.changeRequestUatDefect.findFirst({ where: { id: defectId, changeRequestId: crId }, select: { id: true } });
    if (!row) throw new NotFoundException('Defect not found');
    const data: Prisma.ChangeRequestUatDefectUncheckedUpdateInput = {};
    if (dto.description !== undefined) {
      if (!dto.description.trim()) throw new BadRequestException('Describe the defect');
      data.description = dto.description.trim();
    }
    if (dto.scenarioId !== undefined) data.scenarioId = await this.assertScenario(crId, dto.scenarioId);
    if (dto.comments !== undefined) data.comments = dto.comments?.trim() || null;
    await this.prisma.changeRequestUatDefect.update({ where: { id: defectId }, data });
    return this.view(crId);
  }

  /** Only while nothing has been logged on it — logged time is a record. */
  async removeDefectAsCustomer(crId: string, defectId: string, actor: CustomerActor) {
    const cr = await this.customerCr(crId, actor);
    this.assertStarted(cr);
    const row = await this.prisma.changeRequestUatDefect.findFirst({
      where: { id: defectId, changeRequestId: crId }, select: { id: true, _count: { select: { timeLogs: true } } },
    });
    if (!row) throw new NotFoundException('Defect not found');
    if (row._count.timeLogs) throw new BadRequestException('Time has been logged on this defect — it can no longer be deleted');
    await this.prisma.changeRequestUatDefect.delete({ where: { id: defectId } });
    return this.view(crId);
  }

  // ---- the provider's side ------------------------------------------------------

  private async providerCr(crId: string, clientId: string): Promise<CrState> {
    const cr = await this.prisma.changeRequest.findFirst({ where: { id: crId, clientId }, select: CR_SELECT });
    if (!cr) throw new NotFoundException('Change request not found');
    return cr;
  }

  private handles(cr: CrState, actor: Actor) {
    return this.crs.isAdmin(actor) || (!!cr.functionalAgentUserId && cr.functionalAgentUserId === actor.id);
  }

  /**
   * The scenarios are the provider's (client request): the Admin or the
   * functional agent writes them at Implementation — they come back in UAT for
   * the customer to pass or fail. New ones may be added until UAT closure; one
   * the customer has marked Pass or Fail keeps its wording (only consultant
   * remarks still change) and can't be deleted, so a verdict always matches
   * what was tested.
   */
  /**
   * A scenario's ownership is Admin or the functional agent (client request):
   * it starts as whoever added it, and the functional agent may never hand one
   * to Admin. Older rows hold free text, which stays until someone changes it.
   */
  private assertOwnership(value: string, actor: Actor) {
    if (!(SCENARIO_OWNERS as readonly string[]).includes(value)) throw new BadRequestException('Ownership is Admin or the functional agent');
    if (value === 'ADMIN' && !this.crs.isAdmin(actor)) {
      throw new ForbiddenException("The functional agent can't hand a scenario to Admin");
    }
  }

  async addScenarioAsProvider(crId: string, dto: ProviderUatScenarioDto, clientId: string, actor: Actor) {
    const cr = await this.providerCr(crId, clientId);
    if (!this.handles(cr, actor)) throw new ForbiddenException('Only the functional agent or an Admin can add scenarios');
    this.assertEditable(cr);
    if (!dto.scenario?.trim()) throw new BadRequestException('Name the scenario');
    // Owned by whoever adds it unless they pick otherwise.
    const ownership = dto.ownership || (this.crs.isAdmin(actor) ? 'ADMIN' : 'AGENT');
    this.assertOwnership(ownership, actor);
    const data = this.scenarioData({ ...dto, ownership });
    const consultantRemarks = dto.consultantRemarks?.trim() || null;
    await this.prisma.$transaction(async (tx) => {
      const last = await tx.changeRequestUatScenario.aggregate({ where: { changeRequestId: crId }, _max: { seq: true } });
      await tx.changeRequestUatScenario.create({
        data: {
          ...(data as Prisma.ChangeRequestUatScenarioUncheckedCreateInput), clientId, changeRequestId: crId,
          seq: (last._max.seq ?? 0) + 1, scenario: dto.scenario!.trim(), consultantRemarks,
        },
      });
    });
    return this.view(crId);
  }

  async updateScenarioAsProvider(crId: string, scenarioId: string, dto: ProviderUatScenarioDto, clientId: string, actor: Actor) {
    const cr = await this.providerCr(crId, clientId);
    if (!this.handles(cr, actor)) throw new ForbiddenException('Only the functional agent or an Admin can edit scenarios');
    this.assertEditable(cr);
    const row = await this.prisma.changeRequestUatScenario.findFirst({ where: { id: scenarioId, changeRequestId: crId } });
    if (!row) throw new NotFoundException('Scenario not found');
    const { consultantRemarks, ...fields } = dto;
    if (fields.ownership !== undefined && (fields.ownership || null) !== row.ownership) {
      this.assertOwnership(fields.ownership ?? '', actor);
    }
    if (row.status && this.rewords(row, fields)) {
      throw new BadRequestException(`The customer has marked scenario ${row.seq} ${row.status === 'PASS' ? 'Pass' : 'Fail'} — only consultant remarks can change now`);
    }
    await this.prisma.changeRequestUatScenario.update({
      where: { id: scenarioId },
      data: {
        ...this.scenarioData(fields, row),
        ...(consultantRemarks !== undefined ? { consultantRemarks: consultantRemarks?.trim() || null } : {}),
      },
    });
    return this.view(crId);
  }

  async removeScenarioAsProvider(crId: string, scenarioId: string, clientId: string, actor: Actor) {
    const cr = await this.providerCr(crId, clientId);
    if (!this.handles(cr, actor)) throw new ForbiddenException('Only the functional agent or an Admin can delete scenarios');
    this.assertEditable(cr);
    const row = await this.prisma.changeRequestUatScenario.findFirst({ where: { id: scenarioId, changeRequestId: crId }, select: { id: true, seq: true, status: true } });
    if (!row) throw new NotFoundException('Scenario not found');
    if (row.status) throw new BadRequestException(`The customer has marked scenario ${row.seq} ${row.status === 'PASS' ? 'Pass' : 'Fail'} — it can no longer be deleted`);
    await this.prisma.changeRequestUatScenario.delete({ where: { id: scenarioId } }); // its defects keep their rows, scenario cleared
    return this.view(crId);
  }

  /** Would these provider fields change what the scenario says? */
  private rewords(
    row: { scenario: string; startAt: Date | null; endAt: Date | null; clientRepresentative: string | null; ownership: string | null },
    f: ScenarioFields,
  ) {
    const text = (v: string | null | undefined, cur: string | null) => v !== undefined && (v?.trim() || null) !== (cur?.trim() || null);
    const when = (v: string | null | undefined, cur: Date | null) => {
      if (v === undefined) return false;
      const d = this.parseWhen(v, 'Date');
      return (d?.getTime() ?? null) !== (cur?.getTime() ?? null);
    };
    return text(f.scenario, row.scenario) || text(f.clientRepresentative, row.clientRepresentative) || text(f.ownership, row.ownership)
      || when(f.startAt, row.startAt) || when(f.endAt, row.endAt);
  }

  /**
   * The Admin or the functional agent assigns a defect and moves its status;
   * its assignee may move the status too. Either may write comments.
   */
  async updateDefectAsProvider(crId: string, defectId: string, dto: ProviderUatDefectDto, clientId: string, actor: Actor) {
    const cr = await this.providerCr(crId, clientId);
    this.assertEditable(cr);
    const row = await this.prisma.changeRequestUatDefect.findFirst({ where: { id: defectId, changeRequestId: crId } });
    if (!row) throw new NotFoundException('Defect not found');
    const handler = this.handles(cr, actor);
    const assignee = !!row.assigneeUserId && row.assigneeUserId === actor.id;
    if (!handler && !assignee) throw new ForbiddenException('You cannot change this defect');
    if (!handler && dto.assigneeUserId !== undefined) throw new ForbiddenException('Only the functional agent or an Admin can assign a defect');

    // A Fixed defect keeps who fixed it (client request): reassigning means
    // moving it back first — in this request or an earlier one.
    const reassigning = dto.assigneeUserId !== undefined && (dto.assigneeUserId || null) !== row.assigneeUserId;
    if (reassigning && isFixed(dto.status ?? row.status)) {
      throw new BadRequestException('This defect is Fixed — move it back to In progress to reassign it');
    }
    const data: Prisma.ChangeRequestUatDefectUncheckedUpdateInput = {};
    if (dto.assigneeUserId !== undefined) {
      if (dto.assigneeUserId) {
        const u = await this.prisma.user.findFirst({ where: { id: dto.assigneeUserId, clientId, customerCompanyId: null, isActive: true }, select: { id: true } });
        if (!u) throw new BadRequestException('Pick an active staff member as the assignee');
        // The same people as the Implementation tasks (client request): the
        // client's consultants for the CR's product, plus the functional agent.
        // The defect's current assignee may stay.
        if (dto.assigneeUserId !== row.assigneeUserId) {
          const scope = await this.prisma.changeRequest.findUnique({
            where: { id: crId }, select: { customerCompanyId: true, productId: true, moduleId: true, functionalAgentUserId: true },
          });
          const allowed = scope ? await crTaskAssignees(this.prisma, clientId, scope) : null;
          if (allowed && !allowed.some((a) => a.id === dto.assigneeUserId)) {
            throw new BadRequestException("Pick one of the client's consultants for this product as the assignee");
          }
        }
      }
      data.assigneeUserId = dto.assigneeUserId || null;
    }
    // Fixed needs time on the defect (client request): hours entered with the
    // move are booked with it; with none, the defect must already carry logged
    // time (so a reopen's re-fix asks nothing). Time spent sums every entry.
    let fixLog: Prisma.ChangeRequestUatDefectTimeUncheckedCreateInput | null = null;
    if (dto.status !== undefined && dto.status !== row.status) {
      const allowed = (await this.defectStatuses(clientId)).map((o) => o.value);
      if (!allowed.includes(dto.status)) throw new BadRequestException('Pick a status from the UAT Defect Status list');
      data.status = dto.status;
      if (isFixed(dto.status) && !isFixed(row.status) && Number(dto.logHours) > 0) {
        fixLog = {
          defectId, hours: new Prisma.Decimal(Number(dto.logHours).toFixed(2)), note: dto.logNote?.trim() || null,
          userId: actor.id, userName: await this.nameOf(actor.id),
        };
      }
    }
    // Taking a Fixed defect back to work needs the reason (client request).
    const reopening = !!data.status && isFixed(row.status) && !isFixed(String(data.status));
    const reopenNote = dto.reopenNote?.trim();
    if (reopening && !reopenNote) throw new BadRequestException('Give the reason for reopening the defect');
    if (data.status && isFixed(String(data.status)) && !fixLog
      && !(await this.prisma.changeRequestUatDefectTime.count({ where: { defectId } }))) {
      throw new BadRequestException('Log the time the fix took to mark the defect Fixed');
    }
    if (dto.comments !== undefined) data.comments = dto.comments?.trim() || null;
    await this.prisma.$transaction([
      ...(fixLog ? [this.prisma.changeRequestUatDefectTime.create({ data: fixLog })] : []),
      this.prisma.changeRequestUatDefect.update({ where: { id: defectId }, data }),
    ]);
    if (reopening) {
      await logCrActivity(this.prisma, {
        clientId, changeRequestId: crId, actorUserId: actor.id, type: DEFECT_REOPENED,
        summary: `Reopened defect ${defectCode(row.defectNumber)}: ${reopenNote}`, meta: { defectId, reason: reopenNote },
      });
    }
    // A new assignee hears of it (Email Configuration's CR_DEFECT_ASSIGNED).
    const to = dto.assigneeUserId || null;
    if (to && to !== row.assigneeUserId && to !== actor.id) {
      const u = await this.prisma.user.findUnique({ where: { id: to }, select: { id: true, email: true, name: true, username: true } });
      if (u) {
        this.notify.fire(clientId, 'CR_DEFECT_ASSIGNED', crId, {
          actorId: actor.id,
          people: { DEFECT_ASSIGNEE: [u] },
          bellTitle: `UAT defect ${defectCode(row.defectNumber)} assigned to you`,
          vars: { ...(await this.defectVars(row.defectNumber, row.description, row.scenarioId)) },
        });
      }
    }
    return this.view(crId);
  }

  /** The defect's placeholder values for its emails. */
  private async defectVars(n: number, description: string, scenarioId: string | null) {
    const s = scenarioId
      ? await this.prisma.changeRequestUatScenario.findUnique({ where: { id: scenarioId }, select: { seq: true, scenario: true } })
      : null;
    return { defectCode: defectCode(n), defectDescription: description, scenario: s ? `${s.seq}. ${s.scenario}` : null };
  }

  /** Hours on a defect, added as entries like task time — the assignee's, the functional agent's or an Admin's. */
  async logTime(crId: string, defectId: string, dto: UatTimeDto, clientId: string, actor: Actor) {
    const cr = await this.providerCr(crId, clientId);
    this.assertEditable(cr);
    const row = await this.prisma.changeRequestUatDefect.findFirst({ where: { id: defectId, changeRequestId: crId }, select: { assigneeUserId: true, status: true } });
    if (!row) throw new NotFoundException('Defect not found');
    if (!this.handles(cr, actor) && row.assigneeUserId !== actor.id) throw new ForbiddenException('Only the assignee, the functional agent or an Admin can log time');
    // A Fixed defect's time went in with its fix; more work means moving it back first.
    if (isFixed(row.status)) throw new BadRequestException('This defect is Fixed — move it back to In progress to log more time');
    if (!(dto.hours > 0)) throw new BadRequestException('Hours must be greater than zero');
    await this.prisma.changeRequestUatDefectTime.create({
      data: {
        defectId, hours: new Prisma.Decimal(dto.hours.toFixed(2)), note: dto.note?.trim() || null,
        userId: actor.id, userName: await this.nameOf(actor.id),
      },
    });
    return this.view(crId);
  }
}
