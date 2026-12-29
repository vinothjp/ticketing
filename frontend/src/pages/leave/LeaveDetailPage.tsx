import { useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Check, ChevronLeft, X } from 'lucide-react';
import api from '../../lib/api';
import { useDateFormat } from '@/lib/dateFormat';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import {
  DAY_PARTS, KIND_LABEL, LOP_HINT, LOP_PILL, STATUS_LABEL, STATUS_PILL, dayDate, lopText, minutesText, monthName,
  type LeaveDetail,
} from './leaveMeta';
import { BalancePanel } from './BalancePanel';
import { listUrl } from '@/lib/listState';
import ScreenHelp from '@/components/ScreenHelp';

const errText = (e: { response?: { data?: { message?: string | string[] } } }, fallback: string) => {
  const m = e.response?.data?.message;
  return Array.isArray(m) ? m.join(', ') : m ?? fallback;
};

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="min-w-0">
    <div className="text-xs font-medium text-muted-foreground">{label}</div>
    <div className="mt-0.5 break-words text-sm">{children || '—'}</div>
  </div>
);

/** One leave / permission request (client request): the facts, the employee's permission hours for the month, and the decision. */
export default function LeaveDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { fmtDate, fmtDateTime } = useDateFormat();
  const [note, setNote] = useState('');

  const { data: r, isLoading, isError } = useQuery<LeaveDetail>({
    queryKey: ['leave', 'one', id],
    queryFn: async () => (await api.get(`/api/leave-requests/${id}`)).data,
  });

  const refresh = () => void qc.invalidateQueries({ queryKey: ['leave'] });
  const decide = useMutation({
    mutationFn: async (approve: boolean) => (await api.post(`/api/leave-requests/${id}/decision`, { approve, note: note.trim() || undefined })).data,
    onSuccess: (_d, approve) => { toast.success(approve ? 'Approved' : 'Rejected'); setNote(''); refresh(); },
    onError: (e: Parameters<typeof errText>[0]) => toast.error(errText(e, 'Could not save the decision')),
  });
  const requestCancel = useMutation({
    mutationFn: async () => (await api.post(`/api/leave-requests/${id}/cancel-request`, { note: note.trim() || undefined })).data,
    onSuccess: () => { toast.success('Cancellation requested'); setNote(''); refresh(); },
    onError: (e: Parameters<typeof errText>[0]) => toast.error(errText(e, 'Could not request the cancellation')),
  });
  const decideCancel = useMutation({
    mutationFn: async (approve: boolean) => (await api.post(`/api/leave-requests/${id}/cancel-decision`, { approve, note: note.trim() || undefined })).data,
    onSuccess: (_d, approve) => { toast.success(approve ? 'Cancellation approved — the request is cancelled' : 'Cancellation rejected'); setNote(''); refresh(); },
    onError: (e: Parameters<typeof errText>[0]) => toast.error(errText(e, 'Could not save the decision')),
  });
  const cancel = useMutation({
    mutationFn: async () => (await api.post(`/api/leave-requests/${id}/cancel`, { note: note.trim() || undefined })).data,
    onSuccess: () => { toast.success('Request cancelled'); setNote(''); refresh(); },
    onError: (e: Parameters<typeof errText>[0]) => toast.error(errText(e, 'Could not cancel')),
  });

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (isError || !r) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">This request was not found, or you cannot see it.</p>
        <Button variant="outline" onClick={() => navigate(listUrl('/leave'))}>Back to the list</Button>
      </div>
    );
  }

  const when = r.toDate !== r.fromDate ? `${fmtDate(dayDate(r.fromDate))} – ${fmtDate(dayDate(r.toDate))}` : fmtDate(dayDate(r.fromDate));
  const busy = decide.isPending || cancel.isPending || requestCancel.isPending || decideCancel.isPending;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2"><Link to={listUrl('/leave')}><ChevronLeft className="size-4" /> Leave &amp; Permission</Link></Button>
        <h1 className="text-2xl font-bold tracking-tight">{r.requestNumber}</h1>
        <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-semibold">{KIND_LABEL[r.kind]}</span>
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_PILL[r.status] ?? ''}`}>{STATUS_LABEL[r.status] ?? r.status}</span>
        {r.status === 'APPROVED' && r.cancelRequestStatus === 'PENDING' && (
          <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-800">Cancellation requested</span>
        )}
        {lopText(r) && <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${LOP_PILL}`} title={LOP_HINT}>{lopText(r)}</span>}
        <ScreenHelp className="ml-auto" />
      </div>

      {/* One box for the whole request (client request) — sections apart by spacing alone. */}
      <div className="space-y-5 rounded-lg border bg-card p-4">
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Employee">{r.employeeName}{r.employeeId ? ` · ${r.employeeId}` : ''}</Field>
          <Field label="Reporting manager">{r.managerName}</Field>
          <Field label="Requested on">{fmtDateTime(r.createdAt)}{r.createdByName && r.createdByName !== r.employeeName ? ` by ${r.createdByName}` : ''}</Field>
          {r.kind === 'LEAVE' ? (
            <>
              <Field label="Leave type">{r.leaveType}</Field>
              <Field label="Dates">{when}</Field>
              <Field label="Duration">
                {r.days} day{r.days === 1 ? '' : 's'}{r.dayPart !== 'FULL' ? (() => { const p = DAY_PARTS.find((x) => x.value === r.dayPart); return p ? ` (${p.label.toLowerCase()}${p.hours ? `, ${p.hours}` : ''})` : ''; })() : ''}
              </Field>
            </>
          ) : (
            <>
              <Field label="Date">{when}</Field>
              <Field label="Time">{r.startTime} – {r.endTime}</Field>
              <Field label="Duration">{minutesText(r.minutes)}</Field>
            </>
          )}
          {lopText(r) && (
            <Field label="Loss of pay">
              {r.kind === 'LEAVE'
                ? `${r.lop} of ${r.days} day${r.days === 1 ? '' : 's'} past this payroll month's paid leaves`
                : "Past this payroll month's paid permissions"}
            </Field>
          )}
          <div className="sm:col-span-3"><Field label="Reason"><span className="whitespace-pre-wrap">{r.reason}</span></Field></div>
        </div>

        {r.balance && (
          <BalancePanel bare balance={r.balance} title={`${r.employeeName}'s permission hours — ${monthName(r.balance.month)}`} />
        )}

        <div className="space-y-3">
          <h2 className="text-sm font-semibold">Approval</h2>
          {r.status === 'PENDING' ? (
            <p className="text-sm text-muted-foreground">
              Waiting for <b>{r.approverNote}</b>
              {r.approvalScope === 'ALL_LEVELS' && r.approvers.length > 1 ? ' (any one of them)' : ''}. An Admin can also decide it.
            </p>
          ) : (
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label={r.status === 'CANCELLED' ? 'Cancelled by' : 'Decided by'}>{r.decidedByName}</Field>
              <Field label="On">{r.decidedAt ? fmtDateTime(r.decidedAt) : ''}</Field>
              <Field label="Note">{r.decisionNote}</Field>
            </div>
          )}

          {r.cancelRequestStatus !== 'NONE' && (
            <div className="space-y-2">
              <h2 className="text-sm font-semibold">Cancellation request</h2>
              {r.cancelRequestStatus === 'PENDING' && (
                <p className="text-sm text-muted-foreground">
                  {r.employeeName} asked to cancel this on {r.cancelRequestedAt ? fmtDateTime(r.cancelRequestedAt) : ''} — waiting for <b>{r.approverNote}</b>. An Admin can also decide it.
                </p>
              )}
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Requested on">{r.cancelRequestedAt ? fmtDateTime(r.cancelRequestedAt) : ''}</Field>
                <div className="sm:col-span-2"><Field label="Reason"><span className="whitespace-pre-wrap">{r.cancelRequestNote}</span></Field></div>
                {r.cancelRequestStatus !== 'PENDING' && (
                  <>
                    <Field label={r.cancelRequestStatus === 'APPROVED' ? 'Cancellation approved by' : 'Cancellation rejected by'}>{r.cancelDecidedByName}</Field>
                    <Field label="On">{r.cancelDecidedAt ? fmtDateTime(r.cancelDecidedAt) : ''}</Field>
                    <Field label="Note">{r.cancelDecisionNote}</Field>
                  </>
                )}
              </div>
            </div>
          )}

          {(r.canDecide || r.canCancel || r.canRequestCancel || r.canDecideCancel) && (
            <div className="space-y-2">
              <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={1000}
                placeholder={r.canDecide || r.canDecideCancel ? 'Note (required to reject)' : r.canRequestCancel ? 'Reason for the cancellation (optional)' : 'Note (optional)'} />
              <div className="flex flex-wrap gap-2">
                {r.canDecide && (
                  <>
                    <Button disabled={busy} onClick={() => decide.mutate(true)}><Check className="size-4" /> Approve</Button>
                    <Button variant="outline" className="text-red-700" disabled={busy || !note.trim()} title={note.trim() ? undefined : 'Write the reason in the note'}
                      onClick={() => decide.mutate(false)}><X className="size-4" /> Reject</Button>
                  </>
                )}
                {r.canDecideCancel && (
                  <>
                    <Button disabled={busy} onClick={() => decideCancel.mutate(true)}><Check className="size-4" /> Approve cancellation</Button>
                    <Button variant="outline" className="text-red-700" disabled={busy || !note.trim()} title={note.trim() ? undefined : 'Write the reason in the note'}
                      onClick={() => decideCancel.mutate(false)}><X className="size-4" /> Reject cancellation</Button>
                  </>
                )}
                {r.canRequestCancel && (
                  <Button variant="outline" className="ml-auto" disabled={busy} onClick={() => requestCancel.mutate()}>Request cancellation</Button>
                )}
                {r.canCancel && (
                  <Button variant="ghost" className="ml-auto" disabled={busy} onClick={() => cancel.mutate()}>Cancel request</Button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
