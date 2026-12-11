import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check } from 'lucide-react';
import { useDateFormat } from '@/lib/dateFormat';
import api from '../../../lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { DateField } from '@/components/ui/date-field';
import { OptionSelect } from '../OptionSelect';
import { useAuth } from '../../../context/AuthContext';
import {
  CAB_STAGE, stagesFor, stageIndexIn, dateVal, hidesCab, handlesCr, shownStage, type ChangeRequest,
} from '../changeRequestMeta';
import { Field, InfoTip } from './section';
import CrTasksPanel from './CrTasksPanel';
import { CabApprovals, FreeFunctionalAgent, PlanningApprovals, ReviewSection } from './CommercialPanels';
import UatPanel from './UatPanel';

// What each stage is for — shown on hover of the ⓘ beside the stage's name,
// never as a line in the panel (client request).
const STAGE_HINTS: Record<string, string> = {
  Submission: 'An Admin reviews the change: Commercial or Free, then the FSD approval agent — a commercial change once the customer accepts the charge. Confirming the FSD agent moves the change to Planning.',
  Planning: 'The FSD approval agent sends the FSD for the customer’s approval. A commercial change moves on to Commercial by itself once they approve it; a free one waits for an Admin to pick the functional agent, which moves it to Implementation.',
  'Commercial': 'Admins only: send the commercial amount for the customer’s approval; once they approve it, pick the functional agent, which moves the change to Implementation.',
  Implementation: 'The work itself, as tasks, and the UAT scenarios the customer will test — added by the functional agent or an Admin. Save moves the change to UAT once every task is completed or cancelled and there is at least one scenario; the tasks and schedule are then locked.',
  UAT: 'Run by the customer: they kick it off, mark each scenario Pass or Fail and raise defects, then close it — once every scenario has passed and every defect is fixed. You can add scenarios (a marked one keeps its wording), add consultant remarks, assign the defects and log time. UAT closure moves the change to Release and locks UAT.',
  Release: 'Record how and when the change was released to production. Save moves the change to Review once the deployment date is entered; Release is then locked.',
  Review: 'The customer writes their review of the change. Acknowledging it closes the change request.',
  Close: 'Reached when the customer’s review is acknowledged. The change request is closed.',
};

// Only the fields a stage owns live here — the change's own content sits in the
// left-hand ContentPanel and stays editable at every stage.
const seed = (cr: ChangeRequest) => ({
  // Planning
  impact: cr.impact ?? '',
  risk: cr.risk ?? '',
  benefitToCustomer: cr.benefitToCustomer ?? '',
  servicesAffected: cr.servicesAffected ?? '',
  // Implementation: the schedule and the estimate (client request — moved here
  // from Planning / Impact Analysis; the customer sees them too).
  crStartDate: dateVal(cr.crStartDate),
  crEndDate: dateVal(cr.crEndDate),
  estimatedHours: cr.estimatedHours != null && cr.estimatedHours !== '' ? String(Number(cr.estimatedHours)) : '',
  // Commercial
  // Implementation (formerly the Development section)
  developer: cr.developer ?? '',
  developmentStatus: cr.developmentStatus ?? '',
  developmentStartDate: dateVal(cr.developmentStartDate),
  completionDate: dateVal(cr.completionDate),
  transportNumber: cr.transportNumber ?? '',
  gitRepository: cr.gitRepository ?? '',
  buildNumber: cr.buildNumber ?? '',
  // Release (formerly the Deployment section)
  deploymentPlan: cr.deploymentPlan ?? '',
  goLiveChecklist: cr.goLiveChecklist ?? '',
  rollbackPlan: cr.rollbackPlan ?? '',
  transportList: cr.transportList ?? '',
  deploymentDate: dateVal(cr.deploymentDate),
  supportWindow: cr.supportWindow ?? '',
});

type FormKey = keyof ReturnType<typeof seed>;

// Which form keys each stage owns (persisted on Save/Done for that stage).
const OWNED: Record<string, FormKey[]> = {
  Submission: [],
  Planning: ['impact', 'risk', 'benefitToCustomer', 'servicesAffected'],
  // The amount approval saves itself; CAB has no other fields (client request).
  'Commercial': [],
  // The tasks grid replaced the build fields here (client request); they save themselves.
  // The schedule and the estimate save themselves (client request) — see `saveSchedule`.
  Implementation: [],
  // The UAT grids save themselves (client request; they replaced the old UAT fields).
  UAT: [],
  Release: ['deploymentPlan', 'goLiveChecklist', 'rollbackPlan', 'transportList', 'deploymentDate', 'supportWindow'],
  Review: [],
  Close: [],
};

// Keys that must reach the API as a date-or-null rather than an empty string.
const DATE_KEYS: FormKey[] = ['crStartDate', 'crEndDate', 'developmentStartDate', 'completionDate', 'deploymentDate'];

export default function StagePanel({ cr, stage }: { cr: ChangeRequest; stage: string }) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const { fmtDateTime } = useDateFormat();
  const [form, setForm] = useState(() => seed(cr));
  const [note, setNote] = useState((cr.stageNotes ?? {})[stage] ?? '');
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  useEffect(() => { setForm(seed(cr)); setNote((cr.stageNotes ?? {})[stage] ?? ''); }, [cr.id, stage]); // eslint-disable-line react-hooks/exhaustive-deps

  // A Free change runs six stages, a Commercial one all eight — seven for
  // anyone but an Admin, who never sees Commercial (client request).
  const hideCab = hidesCab(user?.roles);
  const STAGES = stagesFor(cr.billing, hideCab);
  const current = stageIndexIn(STAGES, shownStage(cr.stage, hideCab));
  const idx = stageIndexIn(STAGES, stage);
  const relation = idx < current ? 'done' : idx === current ? 'current' : 'future';
  // Where Save takes the change once the stage is complete: the real next stage, CAB included.
  const ALL = stagesFor(cr.billing);
  const nextStage = ALL[stageIndexIn(ALL, cr.stage) + 1];
  // Hidden from this viewer: the change has left Planning for CAB, where only
  // an Admin moves it on — Planning stays "current" for them, without Move.
  const waitingOnAdmin = hideCab && cr.stage === CAB_STAGE;
  // Every stage locks once the change moves past it (client request); UAT and
  // Release open early, from Implementation, whether or not the change has
  // reached them yet. A closed CR is a record: no stage is edited (the server
  // refuses all of it too).
  const implIdx = ALL.indexOf('Implementation');
  const crIdx = stageIndexIn(ALL, cr.stage);
  const closed = cr.stage === 'Close';
  const locked = crIdx > ALL.indexOf(stage as (typeof ALL)[number]);
  const openFromImplementation = !closed && !locked && (stage === 'UAT' || stage === 'Release') && crIdx >= implIdx;
  const readOnly = closed || locked || (openFromImplementation ? false : (relation === 'future' || waitingOnAdmin));
  const canAdvance = relation === 'current' && !!nextStage && !waitingOnAdmin;
  const handlerHere = handlesCr(cr, user);

  const buildPayload = () => {
    const payload: Record<string, unknown> = {};
    for (const k of OWNED[stage] ?? []) {
      const v = form[k];
      if (DATE_KEYS.includes(k)) payload[k] = v || null;
      else if (k === 'estimatedHours') payload[k] = String(v).trim() ? Number(v) : null;
      else payload[k] = v;
    }
    payload.stageNotes = { ...(cr.stageNotes ?? {}), [stage]: note };
    return payload;
  };

  const invalidate = () => qc.invalidateQueries({ queryKey: ['change-requests'] });

  // Scheduled start / end and Estimated hours save on their own as soon as they
  // are filled (client request), not with the stage's Save. A refused value
  // (end before start, a task left outside the dates…) goes back to the saved one.
  const saveSchedule = useMutation({
    mutationFn: (patch: { crStartDate?: string | null; crEndDate?: string | null; estimatedHours?: number | null }) =>
      api.patch(`/api/change-requests/${cr.id}`, patch),
    onSuccess: () => invalidate(),
    onError: (e: any, patch) => {
      toast.error(e.response?.data?.message || 'Could not save');
      const saved = seed(cr);
      set(Object.fromEntries(Object.keys(patch).map((k) => [k, saved[k as FormKey]])) as Partial<typeof form>);
    },
  });
  const pickDate = (key: 'crStartDate' | 'crEndDate', v: string) => {
    if (v === form[key]) return;
    set({ [key]: v } as Partial<typeof form>);
    saveSchedule.mutate({ [key]: v || null });
  };
  // Hours: saved once typing pauses.
  const savedHours = seed(cr).estimatedHours;
  useEffect(() => {
    if (stage !== 'Implementation' || readOnly || form.estimatedHours === savedHours) return;
    const h = form.estimatedHours.trim();
    if (h && !(Number(h) >= 0)) return;
    const t = setTimeout(() => saveSchedule.mutate({ estimatedHours: h ? Number(h) : null }), 800);
    return () => clearTimeout(t);
  }, [form.estimatedHours]); // eslint-disable-line react-hooks/exhaustive-deps

  // There is no Move button (client request): Save stores the stage and, on the
  // current stage, moves the change on as soon as the stage is complete. What
  // still stands in the way is said, but is not an error — the save went in.
  const save = useMutation({
    mutationFn: async () => {
      await api.patch(`/api/change-requests/${cr.id}`, buildPayload());
      if (!canAdvance) return { moved: false as const };
      try {
        await api.post(`/api/change-requests/${cr.id}/advance-stage`, { targetStage: nextStage });
        return { moved: true as const };
      } catch (e: any) {
        if (e.response?.status >= 400 && e.response?.status < 500) return { moved: false as const, pending: e.response?.data?.message as string | undefined };
        throw e;
      }
    },
    onSuccess: (r) => {
      invalidate();
      if (r.moved) toast.success(hideCab && nextStage === CAB_STAGE ? 'Planning completed' : `${stage} completed — moved to ${nextStage}`);
      // Not moved on: say only what still stands in the way — a green "saved"
      // would read as "done" (client request).
      else if ('pending' in r && r.pending) toast.warning(r.pending);
      else toast.success('Stage saved');
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not save'),
  });

  // Review is the customer's (client request): its one action is Acknowledge,
  // which closes the change once they have written their review.
  const acknowledge = useMutation({
    mutationFn: () => api.post(`/api/change-requests/${cr.id}/review/acknowledge`),
    onSuccess: () => { invalidate(); toast.success(`${cr.crNumber} ${cr.title} has been closed successfully`); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not acknowledge the review'),
  });
  const atReview = stage === 'Review' && relation === 'current';
  const reviewWritten = !!cr.customerReview?.trim();

  const busy = save.isPending || acknowledge.isPending;
  const relationBadge = useMemo(() => {
    if (relation === 'done') return <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">Completed</span>;
    if (relation === 'current') return <span className="rounded-full bg-accent px-2 py-0.5 text-xs font-medium text-accent-foreground">Current stage</span>;
    // Not reached yet but already editable (UAT / Release) — never shown as locked.
    if (openFromImplementation) return <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">Open</span>;
    // A stage not reached yet carries no badge (client request — no lock icons).
    return null;
  }, [relation, openFromImplementation]);

  return (
    <div className="overflow-hidden rounded-xl border">
      {/* The stage's one action is Save, in the header (client request — no Move
          button): on the current stage it also moves the change on once the
          stage is complete. */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-4 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-semibold text-foreground" title={stage}>{stage}</span>
          {STAGE_HINTS[stage] && <InfoTip hint={STAGE_HINTS[stage]} label={`About the ${stage} stage`} />}
          {relationBadge}
        </div>
        {/* Review and Close carry nothing of the provider's to save: Review's one
            action, Acknowledge, sits under the customer's review (client request). */}
        {/* Submission ends on the review's own Confirm (client request) — no Save here either. */}
        {!readOnly && stage !== 'Review' && stage !== 'Close' && stage !== 'Submission' && (
          <Button size="sm" variant={canAdvance ? 'default' : 'outline'} disabled={busy} onClick={() => save.mutate()}
            title={canAdvance ? 'Save this stage — once its work is complete, the change moves on' : undefined}>
            {save.isPending ? 'Saving…' : 'Save'}
          </Button>
        )}
      </div>
      <div className="space-y-4 p-4">
        {waitingOnAdmin && stage === 'Planning' && (
          <p className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
            Planning is complete. An Admin will take the change on to Implementation.
          </p>
        )}
        {readOnly && !closed && !locked && !(waitingOnAdmin && stage === 'Planning') && (
          <p className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
            This stage becomes active once the previous stage is completed. You can view it, but not edit or complete it yet.
          </p>
        )}

        {/* Closed: the one line that says so (client request). */}
        {stage === 'Close' && cr.stage === 'Close' && (
          <p className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-700 dark:text-emerald-400">
            {cr.crNumber} {cr.title} has been closed successfully
          </p>
        )}

        {/* Review: written by the customer, read here. */}
        {stage === 'Review' && (
          reviewWritten ? (
            <Field label="Customer's review">
              <p className="whitespace-pre-wrap rounded-md border bg-muted/30 px-3 py-2 text-sm">{cr.customerReview}</p>
              <p className="text-xs text-muted-foreground">
                {cr.customerReviewByName ? `${cr.customerReviewByName} · ` : ''}{cr.customerReviewAt ? fmtDateTime(cr.customerReviewAt) : ''}
                {cr.reviewAcknowledgedAt ? ` · acknowledged ${fmtDateTime(cr.reviewAcknowledgedAt)}` : ''}
              </p>
            </Field>
          ) : relation !== 'future' && (
            <p className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
              Waiting for the customer to write their review. Acknowledge it to close the change request.
            </p>
          )
        )}
        {/* Acknowledge, below the review it acknowledges: it closes the change. */}
        {atReview && (
          <div className="flex justify-end">
            <Button size="sm" disabled={busy || !reviewWritten}
              title={reviewWritten ? "Acknowledge the customer's review and close the change request" : 'Waiting for the customer to write their review'}
              onClick={() => acknowledge.mutate()}>
              <Check className="mr-1 h-3.5 w-3.5" />Acknowledge
            </Button>
          </div>
        )}

        {stage === 'Submission' && <ReviewSection cr={cr} beforeSave={() => api.patch(`/api/change-requests/${cr.id}`, buildPayload())} />}

        {/* Commercial on a commercial change: the amount (Admins only — the
            stage is hidden from everyone else). */}
        {stage === CAB_STAGE && cr.billing === 'COMMERCIAL' && <CabApprovals cr={cr} readOnly={readOnly} completed={relation === 'done'} />}

        {/* Implementation: the schedule, then the tasks grid. The chat has its
            own tab (client request). */}
        {stage === 'Implementation' && (
          <>
            {/* Saved on their own as soon as they are filled (client request); the customer sees them on their screen. */}
            <fieldset disabled={readOnly} className="grid grid-cols-1 gap-3 disabled:opacity-70 sm:grid-cols-3">
              <Field label="Scheduled Start Date"><DateField value={form.crStartDate} onChange={(v) => pickDate('crStartDate', v)} max={form.crEndDate || undefined} /></Field>
              <Field label="Scheduled End Date"><DateField value={form.crEndDate} onChange={(v) => pickDate('crEndDate', v)} min={form.crStartDate || undefined} /></Field>
              <Field label="Estimated hours">
                <Input type="number" min="0" step="0.5" value={form.estimatedHours} onChange={(e) => set({ estimatedHours: e.target.value })} placeholder="0" />
              </Field>
            </fieldset>
            <Field label="Tasks"><CrTasksPanel cr={cr} readOnly={readOnly}
              schedule={{ start: form.crStartDate, end: form.crEndDate, unsaved: form.crStartDate !== dateVal(cr.crStartDate) || form.crEndDate !== dateVal(cr.crEndDate) }} /></Field>
            {/* The UAT scenarios are written here, below the tasks (client request);
                the customer marks them Pass / Fail in UAT. UAT needs at least one. */}
            <UatPanel crId={cr.id} side="provider" handler={handlerHere} userId={user?.id} mode="scenarios" />
          </>
        )}

        {/* Planning (client request): Impact over Risk on the left, Benefit and
            Services affected as tall boxes beside them; then the FSD at full
            width; then the stage notes. */}
        {/* A Free change's functional agent heads Planning, above Impact (client request). */}
        {stage === 'Planning' && cr.billing === 'FREE' && <FreeFunctionalAgent cr={cr} readOnly={readOnly} />}
        {stage === 'Planning' && (
          <fieldset disabled={readOnly} className="grid grid-cols-1 gap-3 disabled:opacity-70 md:grid-cols-3">
            <div className="space-y-3">
              <Field label="Impact"><OptionSelect listKey="impact" value={form.impact} onChange={(v) => set({ impact: v })} /></Field>
              <Field label="Risk"><OptionSelect listKey="risk" value={form.risk} onChange={(v) => set({ risk: v })} /></Field>
            </div>
            <Field label="Benefit to business of the change" className="flex flex-col">
              <Textarea className="min-h-24 flex-1 resize-none" value={form.benefitToCustomer} onChange={(e) => set({ benefitToCustomer: e.target.value })} />
            </Field>
            <Field label="Services Affected" className="flex flex-col">
              <Textarea className="min-h-24 flex-1 resize-none" value={form.servicesAffected} onChange={(e) => set({ servicesAffected: e.target.value })} />
            </Field>
          </fieldset>
        )}
        {stage === 'Planning' && cr.billing && <PlanningApprovals cr={cr} readOnly={readOnly} completed={relation === 'done' || waitingOnAdmin} />}

        <fieldset disabled={readOnly} className="space-y-3 disabled:opacity-70">
          {stage === 'Release' && (
            <>
              <Field label="Deployment Plan"><Textarea rows={3} value={form.deploymentPlan} onChange={(e) => set({ deploymentPlan: e.target.value })} /></Field>
              <Field label="Go Live Checklist"><Textarea rows={3} value={form.goLiveChecklist} onChange={(e) => set({ goLiveChecklist: e.target.value })} /></Field>
              <Field label="Rollback Plan"><Textarea rows={3} value={form.rollbackPlan} onChange={(e) => set({ rollbackPlan: e.target.value })} /></Field>
              <Field label="Transport List"><Textarea rows={2} value={form.transportList} onChange={(e) => set({ transportList: e.target.value })} /></Field>
              <Field label="Deployment Date"><DateField value={form.deploymentDate} onChange={(v) => set({ deploymentDate: v })} /></Field>
              <Field label="Support Window"><Input value={form.supportWindow} onChange={(e) => set({ supportWindow: e.target.value })} placeholder="e.g. 2 weeks hypercare" /></Field>
            </>
          )}

          {/* Review's notes are the customer's own review, shown above; UAT's
              record is its grids. */}
          {/* Close has no stage notes on either side — it only says the CR is closed. */}
          {stage !== 'Review' && stage !== 'UAT' && stage !== 'Close' && <Field label="Stage notes"><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={`Notes for the ${stage} stage`} disabled={stage === 'Submission' && relation !== 'current'} /></Field>}
        </fieldset>

        {/* UAT is the customer's to run; the provider remarks, assigns and logs time. */}
        {stage === 'UAT' && <UatPanel crId={cr.id} side="provider" handler={handlerHere} userId={user?.id} />}
      </div>
    </div>
  );
}
