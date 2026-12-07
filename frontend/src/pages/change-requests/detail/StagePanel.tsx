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
  CAB_STAGE, stagesFor, stageIndexIn, dateVal, hidesCab, shownStage, type ChangeRequest,
} from '../changeRequestMeta';
import { Field, InfoTip } from './section';
import CrTasksPanel from './CrTasksPanel';
import { CabApprovals, PlanningApprovals, ReviewSection } from './CommercialPanels';
import UatPanel from './UatPanel';

// What each stage is for — shown on hover of the ⓘ beside the stage's name,
// never as a line in the panel (client request).
const STAGE_HINTS: Record<string, string> = {
  Submission: 'An Admin reviews the change: Commercial or Free, and the functional agent. A commercial change waits for the customer to accept the charge; a free one goes straight to Implementation.',
  Planning: 'The functional agent sends the FSD for the customer’s approval. Once it is approved, Planning can be completed.',
  'CAB Evaluation': 'Admins only: send the commercial amount for the customer’s approval; once they approve it, move the change to Implementation.',
  Implementation: 'The work itself, as tasks — added by the functional agent or an Admin.',
  UAT: 'Run by the customer: they kick it off, record the scenarios and raise defects, then close it. You add consultant remarks, assign the defects and log time. Release waits for their closure.',
  Release: 'Record how and when the change was released to production.',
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
  // CAB Evaluation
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
  'CAB Evaluation': [],
  // The tasks grid replaced the build fields here (client request); they save themselves.
  Implementation: ['crStartDate', 'crEndDate', 'estimatedHours'],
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
  // anyone but an Admin, who never sees CAB Evaluation (client request).
  const hideCab = hidesCab(user?.roles);
  const STAGES = stagesFor(cr.billing, hideCab);
  const current = stageIndexIn(STAGES, shownStage(cr.stage, hideCab));
  const idx = stageIndexIn(STAGES, stage);
  const relation = idx < current ? 'done' : idx === current ? 'current' : 'future';
  // Where Move actually takes the change: the real next stage, CAB included.
  const ALL = stagesFor(cr.billing);
  const nextStage = ALL[stageIndexIn(ALL, cr.stage) + 1];
  // Hidden from this viewer: the change has left Planning for CAB, where only
  // an Admin moves it on — Planning stays "current" for them, without Move.
  const waitingOnAdmin = hideCab && cr.stage === CAB_STAGE;
  // UAT and Release open from Implementation, whether or not the change has
  // reached them yet, and are never locked again — not even once the CR is
  // closed (client request: consultants edit them at any point after Implementation).
  const implIdx = ALL.indexOf('Implementation');
  const openFromImplementation = (stage === 'UAT' || stage === 'Release') && stageIndexIn(ALL, cr.stage) >= implIdx;
  const readOnly = openFromImplementation ? false : (relation === 'future' || waitingOnAdmin);
  const canAdvance = relation === 'current' && !!nextStage && !waitingOnAdmin;
  const handlerHere = !!user && (user.roles.includes('Admin') || (!!cr.functionalAgentUserId && cr.functionalAgentUserId === user.id));
  // From Planning a non-Admin hands over to the (hidden) CAB stage.
  const moveLabel = hideCab && nextStage === CAB_STAGE ? 'Complete Planning' : `Move to ${nextStage}`;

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

  const save = useMutation({
    mutationFn: () => api.patch(`/api/change-requests/${cr.id}`, buildPayload()),
    onSuccess: () => { invalidate(); toast.success('Stage saved'); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not save'),
  });

  const done = useMutation({
    mutationFn: async () => {
      // Leaving Implementation needs every task finished — say that first, before
      // saving the stage can trip over anything else (the server checks it too).
      if (stage === 'Implementation') {
        const tasks = (await api.get(`/api/change-requests/${cr.id}/tasks`)).data as { status: string }[];
        const open = tasks.filter((t) => t.status === 'OPEN' || t.status === 'IN_PROGRESS').length;
        if (open) throw new Error(`${open} task${open === 1 ? ' is' : 's are'} still open — complete or cancel ${open === 1 ? 'it' : 'them'} before leaving Implementation`);
      }
      await api.patch(`/api/change-requests/${cr.id}`, buildPayload());
      await api.post(`/api/change-requests/${cr.id}/advance-stage`, { targetStage: nextStage });
    },
    onSuccess: () => { invalidate(); toast.success(hideCab && nextStage === CAB_STAGE ? 'Planning completed' : `Completed ${stage} → ${nextStage}`); },
    onError: (e: any) => toast.error(e.response?.data?.message || e.message || 'Could not complete the stage'),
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

  const busy = save.isPending || done.isPending || acknowledge.isPending;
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
      {/* The stage's one action sits in the header, beside its name: on the
          current stage it saves and advances, and on a stage that cannot advance
          (an earlier one, or Close) it just saves. */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-4 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-semibold text-foreground" title={stage}>{stage}</span>
          {STAGE_HINTS[stage] && <InfoTip hint={STAGE_HINTS[stage]} label={`About the ${stage} stage`} />}
          {relationBadge}
        </div>
        {/* Review and Close carry nothing of the provider's to save: Review's one
            action, Acknowledge, sits under the customer's review (client request). */}
        {/* The current stage saves without moving on too — its schedule, notes
            and fields can be stored before the stage is finished. */}
        {!readOnly && stage !== 'Review' && stage !== 'Close' && (canAdvance ? (
          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => save.mutate()}>Save</Button>
            <Button size="sm" disabled={busy} title={hideCab && nextStage === CAB_STAGE ? 'Save this stage and complete it' : `Save this stage and move the change to ${nextStage}`} onClick={() => done.mutate()}>
              <Check className="mr-1 h-3.5 w-3.5" />{moveLabel}
            </Button>
          </div>
        ) : (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => save.mutate()}>Save</Button>
        ))}
      </div>
      <div className="space-y-4 p-4">
        {waitingOnAdmin && stage === 'Planning' && (
          <p className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
            Planning is complete. An Admin will move the change to Implementation.
          </p>
        )}
        {readOnly && !(waitingOnAdmin && stage === 'Planning') && (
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

        {stage === 'Submission' && <ReviewSection cr={cr} />}

        {/* CAB Evaluation on a commercial change: the amount (Admins only — the
            stage is hidden from everyone else). */}
        {stage === CAB_STAGE && cr.billing === 'COMMERCIAL' && <CabApprovals cr={cr} readOnly={readOnly} completed={relation === 'done'} />}

        {/* Implementation: the schedule, then the tasks grid. The chat has its
            own tab (client request). */}
        {stage === 'Implementation' && (
          <>
            {/* Saved with the stage's Save / Move; the customer sees them on their screen. */}
            <fieldset disabled={readOnly} className="grid grid-cols-1 gap-3 disabled:opacity-70 sm:grid-cols-3">
              <Field label="Scheduled Start Date"><DateField value={form.crStartDate} onChange={(v) => set({ crStartDate: v })} /></Field>
              <Field label="Scheduled End Date"><DateField value={form.crEndDate} onChange={(v) => set({ crEndDate: v })} min={form.crStartDate || undefined} /></Field>
              <Field label="Estimated hours">
                <Input type="number" min="0" step="0.5" value={form.estimatedHours} onChange={(e) => set({ estimatedHours: e.target.value })} placeholder="0" />
              </Field>
            </fieldset>
            <Field label="Tasks"><CrTasksPanel cr={cr} readOnly={readOnly}
              schedule={{ start: form.crStartDate, end: form.crEndDate, unsaved: form.crStartDate !== dateVal(cr.crStartDate) || form.crEndDate !== dateVal(cr.crEndDate) }} /></Field>
          </>
        )}

        {/* Planning (client request): Impact over Risk on the left, Benefit and
            Services affected as tall boxes beside them; then the FSD at full
            width; then the stage notes. */}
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
        {stage === 'Planning' && cr.billing === 'COMMERCIAL' && <PlanningApprovals cr={cr} readOnly={readOnly} completed={relation === 'done' || waitingOnAdmin} />}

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
          {stage !== 'Review' && stage !== 'UAT' && stage !== 'Close' && <Field label="Stage notes"><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder={`Notes for the ${stage} stage`} /></Field>}
        </fieldset>

        {/* UAT is the customer's to run; the provider remarks, assigns and logs time. */}
        {stage === 'UAT' && <UatPanel crId={cr.id} side="provider" handler={handlerHere} userId={user?.id} />}
      </div>
    </div>
  );
}
