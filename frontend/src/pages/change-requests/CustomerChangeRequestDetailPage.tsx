import { useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft, CheckCircle2, Circle, FilePlus2, Flag, Lock, Pencil, Send, ShieldCheck, ShieldX, Workflow, XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import api from '../../lib/api';
import { useDateFormat } from '@/lib/dateFormat';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { stagesFor, stageIndexIn, latestOf, type CrApproval } from './changeRequestMeta';
import { CustomerApprovals, CustomerDocuments, FsdDocs } from './CustomerCommercial';
import CrChat from './detail/CrChat';
import StagePipeline from './detail/StagePipeline';
import { DetailsCard, detailsSummary } from './detail/section';

// What the server returns to a customer (CUSTOMER_SELECT, cr-activity.ts): the
// fields of the New Change Request form — the same ones a Change Request ticket
// asks — and where the change stands. Nothing internal is sent.
interface CR {
  id: string;
  crNumber: string;
  title: string;
  description?: string | null;
  priority?: string | null;
  changeType?: string | null;
  changeGroup?: string | null;
  crType?: string | null;
  projectName?: string | null;
  productName?: string | null;
  moduleName?: string | null;
  objective?: string | null;
  reasonForCr?: string | null;
  benefitToCustomer?: string | null;
  stage?: string | null;
  billing?: 'COMMERCIAL' | 'FREE' | null;
  reviewedAt?: string | null;
  functionalAgentName?: string | null;
  fsdComments?: string | null;
  commercialAmount?: string | number | null;
  customerReview?: string | null;
  customerReviewAt?: string | null;
  reviewAcknowledgedAt?: string | null;
  crStartDate?: string | null;
  crEndDate?: string | null;
  estimatedHours?: string | number | null;
  approvals?: CrApproval[];
  approvalStatus: 'NONE' | 'PENDING' | 'APPROVED' | 'REJECTED';
  approvalReason?: string | null;
}

interface HistoryEntry {
  id: string;
  type: string;
  summary: string;
  actorName?: string | null;
  createdAt: string;
}

const HISTORY_ICON: Record<string, typeof Circle> = {
  CREATED: FilePlus2,
  SENT_FOR_APPROVAL: Send,
  CUSTOMER_APPROVED: CheckCircle2,
  CUSTOMER_REJECTED: XCircle,
  STAGE_CHANGED: Workflow,
  STATUS_CHANGED: Flag,
  UPDATED: Pencil,
  CAB_APPROVED: ShieldCheck,
  CAB_REJECTED: ShieldX,
  TICKET_APPROVED: CheckCircle2,
  TICKET_REJECTED: XCircle,
};

// NONE = one the customer raised that the provider hasn't sent back for approval yet.
const badge = (s: string) =>
  s === 'NONE' ? { label: 'With provider', cls: 'bg-blue-500/15 text-blue-600 dark:text-blue-400 border-blue-500/30' }
  : s === 'PENDING' ? { label: 'Awaiting your approval', cls: 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30' }
  : s === 'APPROVED' ? { label: 'Approved', cls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30' }
  : { label: 'Rejected', cls: 'bg-destructive/15 text-destructive border-destructive/30' };

function Row({ label, value, className = '' }: { label: string; value?: string | number | null; className?: string }) {
  const v = value === 0 || value ? String(value) : '';
  return (
    <div className={className}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="whitespace-pre-wrap text-sm text-foreground">{v || '—'}</div>
    </div>
  );
}

// What the customer is told at each stage once it is reached. The provider's
// own fields for a stage (CAB, tasks, UAT records…) are internal and never sent.
const STAGE_TEXT: Record<string, string> = {
  Submission: 'Your provider is reviewing the change request.',
  Planning: 'Your provider is preparing the functional specification (FSD).',
  'CAB Evaluation': 'Your provider is preparing the commercial amount for your approval.',
  Implementation: 'Your provider is building the change.',
  UAT: 'Kick off UAT, record the scenarios you test and any defects, then close UAT.',
  Release: 'The change is being released to your live system.',
  Review: 'The change is live — please write your review of it.',
  Close: 'This change request is closed.',
};

// Which of the customer's decisions belong to which stage.
const STAGE_APPROVALS: Record<string, string[]> = {
  Submission: ['CHARGE'],
  Planning: ['FSD'],
  // The commercial amount is asked at CAB Evaluation (client request).
  'CAB Evaluation': ['QUOTE'],
};

/**
 * The Review stage is theirs (client request): they write the review here, and
 * may rewrite it until their provider acknowledges it — which closes the change.
 */
function ReviewBox({ cr, current }: { cr: CR; current: boolean }) {
  const qc = useQueryClient();
  const { fmtDateTime } = useDateFormat();
  const [notes, setNotes] = useState(cr.customerReview ?? '');
  const open = current && !cr.reviewAcknowledgedAt;
  const submit = useMutation({
    mutationFn: () => api.post(`/api/my-change-requests/${cr.id}/review`, { notes: notes.trim() }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['my-change-requests'] });
      toast.success(cr.customerReview ? 'Review updated' : 'Review sent to your provider');
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not send your review'),
  });
  if (!open) {
    return cr.customerReview ? (
      <div className="space-y-1">
        <div className="text-xs text-muted-foreground">Your review</div>
        <p className="whitespace-pre-wrap text-sm">{cr.customerReview}</p>
        {cr.reviewAcknowledgedAt && <p className="text-xs text-muted-foreground">Acknowledged {fmtDateTime(cr.reviewAcknowledgedAt)}</p>}
      </div>
    ) : null;
  }
  return (
    <div className="space-y-2">
      <label className="text-sm font-medium">Your review <span className="text-destructive">*</span></label>
      <Textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="How did the change work out for you?" />
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {cr.customerReviewAt ? `Sent ${fmtDateTime(cr.customerReviewAt)} — waiting for your provider to acknowledge it.` : 'Your provider closes the change request once they acknowledge it.'}
        </span>
        <Button size="sm" disabled={!notes.trim() || notes.trim() === (cr.customerReview ?? '').trim() || submit.isPending} onClick={() => submit.mutate()}>
          {submit.isPending ? 'Sending…' : cr.customerReview ? 'Update review' : 'Submit review'}
        </Button>
      </div>
    </div>
  );
}

/**
 * The customer's twin of the provider's stage panel: the open stage's name and
 * state, what is happening there, and any decision waiting for them in it.
 */
function CustomerStagePanel({ cr, stage }: { cr: CR; stage: string }) {
  const { fmtDate } = useDateFormat();
  const stages = stagesFor(cr.billing);
  const current = stageIndexIn(stages, cr.stage);
  const idx = stages.indexOf(stage as (typeof stages)[number]);
  const relation = idx < current ? 'done' : idx === current ? 'current' : 'upcoming';
  const kinds = STAGE_APPROVALS[stage] ?? [];
  // UAT is theirs to run from Implementation until the CR closes (client request).
  const uatOpen = stage === 'UAT' && current >= stages.indexOf('Implementation' as (typeof stages)[number]);
  const approvals = (cr.approvals ?? []).filter((a) => kinds.includes(a.kind));

  return (
    <div className="overflow-hidden rounded-xl border">
      <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-4 py-2">
        <span className="text-sm font-semibold text-foreground">{stage}</span>
        {relation === 'done' && <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">Completed</span>}
        {relation === 'current' && <span className="rounded-full bg-accent px-2 py-0.5 text-xs font-medium text-accent-foreground">Current stage</span>}
      </div>
      {/* A stage with nothing to show keeps its header only — no empty box. */}
      <div className="space-y-4 p-4 empty:hidden">
        {stage === 'UAT' && uatOpen ? (
          <UatPanel crId={cr.id} side="customer" />
        ) : relation === 'upcoming' ? (
          <p className="text-sm text-muted-foreground">This stage hasn't started yet.</p>
        ) : (
          <>
            {stage === 'Submission' && cr.billing && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <ReadField label="Commercial / Free">{cr.billing === 'COMMERCIAL' ? 'Commercial (chargeable)' : 'Free of charge'}</ReadField>
                <ReadField label="Functional agent">{cr.functionalAgentName}</ReadField>
              </div>
            )}
            {/* Once the stage is behind them, the decisions say what happened. */}
            {relation === 'current' && approvals.length === 0 && !(stage === 'Submission' && cr.billing) && stage !== 'Review' && stage !== 'Close' && (
              <p className="text-sm text-muted-foreground">{STAGE_TEXT[stage]}</p>
            )}
            {/* A completed stage says so in its header pill alone (client request). */}
            {stage === 'Review' && <ReviewBox cr={cr} current={relation === 'current'} />}
            {stage === 'Close' && relation === 'current' && (
              <p className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm font-medium text-emerald-700 dark:text-emerald-400">
                {cr.crNumber} {cr.title} has been closed successfully
              </p>
            )}
            {stage === 'Implementation' && (cr.crStartDate || cr.crEndDate || cr.estimatedHours != null) && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <ReadField label="Scheduled start">{cr.crStartDate ? fmtDate(cr.crStartDate) : null}</ReadField>
                <ReadField label="Scheduled end">{cr.crEndDate ? fmtDate(cr.crEndDate) : null}</ReadField>
                <ReadField label="Estimated hours">{cr.estimatedHours != null ? String(Number(cr.estimatedHours)) : null}</ReadField>
              </div>
            )}
            <CustomerApprovals crId={cr.id} approvals={cr.approvals ?? []} kinds={kinds} fsdComments={cr.fsdComments} amount={cr.commercialAmount} />
            {/* Every time each approval was sent to them and what they decided —
                one grid per approval, as on the provider's side (client request). */}
            {kinds.map((k) => <ApprovalHistoryGrid key={k} crId={cr.id} kind={k as ApprovalKind} side="customer" />)}
          </>
        )}
      </div>
    </div>
  );
}

export default function CustomerChangeRequestDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [rejectOpen, setRejectOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [tab, setTab] = useState('general');
  // The stage panel shows the open stage — the current one unless they pick another.
  const [selectedStage, setSelectedStage] = useState<string | null>(null);

  const { data: cr, isLoading } = useQuery<CR>({
    queryKey: ['my-change-requests', id],
    queryFn: async () => (await api.get(`/api/my-change-requests/${id}`)).data,
    enabled: !!id,
  });
  const { data: history = [] } = useQuery<HistoryEntry[]>({
    queryKey: ['my-change-requests', id, 'history'],
    queryFn: async () => (await api.get(`/api/my-change-requests/${id}/history`)).data,
    enabled: !!id,
  });
  const { fmtDateTime } = useDateFormat();
  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['my-change-requests'] });
    qc.invalidateQueries({ queryKey: ['notifications'] });
  };
  const approve = useMutation({
    mutationFn: () => api.post(`/api/my-change-requests/${id}/approve`),
    onSuccess: () => { invalidate(); toast.success('Change request approved'); navigate('/my-change-requests'); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error'),
  });
  const reject = useMutation({
    mutationFn: () => api.post(`/api/my-change-requests/${id}/reject`, { reason: reason.trim() }),
    onSuccess: () => { invalidate(); toast.success('Change request rejected'); navigate('/my-change-requests'); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error'),
  });

  if (isLoading || !cr) return <p className="text-muted-foreground">Loading…</p>;
  const stage = selectedStage ?? cr.stage ?? 'Submission';
  const pendingNew = (cr.approvals ?? []).some((a) => a.status === 'PENDING');
  const b = badge(pendingNew ? 'PENDING' : cr.approvalStatus === 'NONE' && cr.billing ? (latestOf(cr.approvals ?? [], 'QUOTE')?.status === 'APPROVED' || cr.billing === 'FREE' ? 'APPROVED' : 'NONE') : cr.approvalStatus);

  return (
    <div>
      <Button variant="ghost" size="sm" className="mb-3 -ml-2" onClick={() => navigate('/my-change-requests')}>
        <ArrowLeft className="size-4" /> Change Request
      </Button>

      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-muted-foreground">{cr.crNumber}</span>
          <h1 className="text-xl font-bold text-foreground">{cr.title}</h1>
          <span className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${b.cls}`}>{b.label}</span>
          <span className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
            Stage: {cr.stage ?? 'Submission'}
          </span>
        </div>
        {cr.approvalStatus === 'PENDING' && !cr.billing && (
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => { setRejectOpen(true); setReason(''); }}>Reject</Button>
            <Button onClick={() => approve.mutate()} disabled={approve.isPending}>Approve</Button>
          </div>
        )}
      </div>

      {cr.approvalStatus === 'REJECTED' && cr.approvalReason && (
        <div className="mb-5 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm">
          <span className="text-muted-foreground">Your rejection reason: </span>{cr.approvalReason}
        </div>
      )}

      {/* The provider's layout (client request): tabs, the stage pipeline, the
          details across the top and the open stage at full width below. */}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="flex w-full items-center gap-1 [&>*]:flex-1">
          <TabsTrigger value="general">General</TabsTrigger>
          <TabsTrigger value="documents">Documents</TabsTrigger>
          <TabsTrigger value="history">Audit history</TabsTrigger>
        </TabsList>

        <TabsContent value="general" className="space-y-4 pt-4">
          <StagePipeline cr={{ ...cr, changeType: cr.changeType ?? null }} selected={stage} onSelect={setSelectedStage} showWorkflow={false} />

          <DetailsCard summary={detailsSummary(cr.title, cr.changeType, cr.changeGroup)}>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
              {cr.productName && <Row label="Product" value={cr.productName} />}
              {cr.productName && <Row label="Module" value={cr.moduleName} />}
              <Row label="Title" value={cr.title} className={cr.productName ? 'md:col-span-2 xl:col-start-1' : 'md:col-span-2'} />
              <Row label="Change type" value={cr.changeType} />
              <Row label="Change group" value={cr.changeGroup} />
              <Row label="CR type" value={cr.crType} />
              {cr.projectName && <Row label="Project" value={cr.projectName} />}
              {!cr.productName && cr.moduleName && <Row label="Module" value={cr.moduleName} />}
              <Row label="Description" value={cr.description} className="md:col-span-2 xl:col-span-4" />
              <Row label="Objective" value={cr.objective} className="md:col-span-2" />
              <Row label="Reason for the change" value={cr.reasonForCr} className="md:col-span-2" />
              <Row label="Benefit to you" value={cr.benefitToCustomer} className="md:col-span-2 xl:col-span-4" />
            </div>
          </DetailsCard>

          <CustomerStagePanel key={stage} cr={cr} stage={stage} />

          <Card>
            <CardHeader><CardTitle className="text-sm">Chat with your provider</CardTitle></CardHeader>
            <CardContent className="pb-5"><CrChat crId={cr.id} base={`/api/my-change-requests/${cr.id}`} /></CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="documents" className="pt-4"><CustomerDocuments crId={cr.id} /></TabsContent>

        <TabsContent value="history" className="pt-4">
          <Card>
            <CardContent className="py-5">
              {history.length === 0 ? (
                <p className="text-sm text-muted-foreground">No history yet.</p>
              ) : (
                <ol className="space-y-3">
                  {history.map((h) => {
                    const Icon = HISTORY_ICON[h.type] ?? Circle;
                    return (
                      <li key={h.id} className="flex gap-3">
                        <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                          <Icon className="size-3.5" />
                        </div>
                        <div className="min-w-0">
                          <div className="text-sm text-foreground">{h.summary}</div>
                          <div className="text-xs text-muted-foreground">
                            {h.actorName ? `${h.actorName} · ` : ''}{fmtDateTime(h.createdAt)}
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ol>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Reject change request</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">The provider will be notified with your reason.</p>
          <Textarea rows={4} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is this change request being rejected?" />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectOpen(false)}>Cancel</Button>
            <Button variant="destructive" disabled={!reason.trim() || reject.isPending} onClick={() => reject.mutate()}>Reject &amp; notify</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
