import { useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft, Check, CheckCircle2, Circle, FilePlus2, Flag, Pencil, Send, ShieldCheck, ShieldX, Workflow, XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import api from '../../lib/api';
import { useDateFormat } from '@/lib/dateFormat';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { stagesFor, stageIndexIn, latestOf, type CrApproval } from './changeRequestMeta';
import { CustomerApprovals, CustomerDocuments } from './CustomerCommercial';
import CrChat from './detail/CrChat';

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

function Row({ label, value }: { label: string; value?: string | number | null }) {
  const v = value === 0 || value ? String(value) : '';
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="whitespace-pre-wrap text-sm text-foreground">{v || '—'}</div>
    </div>
  );
}

/** Where the change is in the fixed eight-stage pipeline. */
function StageBar({ stage, billing }: { stage?: string | null; billing?: string | null }) {
  // A free change runs six stages, a commercial one all eight.
  const CHANGE_STAGES = stagesFor(billing);
  const current = stageIndexIn(CHANGE_STAGES, stage);
  return (
    <Card className="mb-4">
      <CardContent className="py-4">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
          <div className="text-sm">
            <span className="text-muted-foreground">Current stage: </span>
            <span className="font-semibold text-foreground">{CHANGE_STAGES[current]}</span>
          </div>
          <span className="text-xs text-muted-foreground">Stage {current + 1} of {CHANGE_STAGES.length}</span>
        </div>
        <ol className="grid grid-cols-4 gap-1.5 sm:grid-cols-8">
          {CHANGE_STAGES.map((s, i) => {
            const done = i < current;
            const now = i === current;
            return (
              <li key={s} className="min-w-0">
                <div className={`h-1.5 rounded-full ${done || now ? 'bg-primary' : 'bg-muted'}`} />
                <div
                  className={`mt-1.5 flex items-center gap-1 truncate text-[11px] ${now ? 'font-semibold text-foreground' : done ? 'text-foreground' : 'text-muted-foreground'}`}
                  title={s}
                >
                  {done && <Check className="size-3 shrink-0 text-primary" />}
                  <span className="truncate">{s}</span>
                </div>
              </li>
            );
          })}
        </ol>
      </CardContent>
    </Card>
  );
}

export default function CustomerChangeRequestDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [rejectOpen, setRejectOpen] = useState(false);
  const [reason, setReason] = useState('');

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
  const pendingNew = (cr.approvals ?? []).some((a) => a.status === 'PENDING');
  const b = badge(pendingNew ? 'PENDING' : cr.approvalStatus === 'NONE' && cr.billing ? (latestOf(cr.approvals ?? [], 'QUOTE')?.status === 'APPROVED' || cr.billing === 'FREE' ? 'APPROVED' : 'NONE') : cr.approvalStatus);

  return (
    <div className="max-w-4xl">
      <Button variant="ghost" size="sm" className="mb-3 -ml-2" onClick={() => navigate('/my-change-requests')}>
        <ArrowLeft className="size-4" /> Change Request
      </Button>

      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-muted-foreground">{cr.crNumber}</span>
          <h1 className="text-xl font-bold text-foreground">{cr.title}</h1>
          <span className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${b.cls}`}>{b.label}</span>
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

      <StageBar stage={cr.stage} billing={cr.billing} />

      {cr.billing && (
        <p className="mb-4 text-sm text-muted-foreground">
          {cr.billing === 'COMMERCIAL' ? 'Commercial (chargeable)' : 'Free of charge'}
          {cr.functionalAgentName ? ` · Functional agent: ${cr.functionalAgentName}` : ''}
        </p>
      )}

      <div className="space-y-4">
        <CustomerApprovals crId={cr.id} approvals={cr.approvals ?? []} fsdComments={cr.fsdComments} amount={cr.commercialAmount} />

        <Card>
          <CardHeader><CardTitle className="text-sm">Overview</CardTitle></CardHeader>
          <CardContent className="grid grid-cols-1 gap-4 pb-5 sm:grid-cols-3">
            <Row label="Change type" value={cr.changeType} />
            <Row label="Change group" value={cr.changeGroup} />
            <Row label="CR type" value={cr.crType} />
            {cr.projectName && <Row label="Project" value={cr.projectName} />}
            {cr.moduleName && <Row label="Module" value={cr.moduleName} />}
            <div className="sm:col-span-3"><Row label="Description" value={cr.description} /></div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">Business need</CardTitle></CardHeader>
          <CardContent className="grid grid-cols-1 gap-4 pb-5 sm:grid-cols-2">
            <Row label="Objective" value={cr.objective} />
            <Row label="Reason for the change" value={cr.reasonForCr} />
            <div className="sm:col-span-2"><Row label="Benefit to you" value={cr.benefitToCustomer} /></div>
          </CardContent>
        </Card>

        <CustomerDocuments crId={cr.id} />

        <Card>
          <CardHeader><CardTitle className="text-sm">Chat with your provider</CardTitle></CardHeader>
          <CardContent className="pb-5"><CrChat crId={cr.id} base={`/api/my-change-requests/${cr.id}`} /></CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle className="text-sm">Audit history</CardTitle></CardHeader>
          <CardContent className="pb-5">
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
      </div>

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
