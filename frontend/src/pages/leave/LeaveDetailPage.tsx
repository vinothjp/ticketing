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
  DAY_PARTS, KIND_LABEL, STATUS_LABEL, STATUS_PILL, dayDate, minutesText, monthName,
  type LeaveDetail,
} from './leaveMeta';
import { BalancePanel } from './BalancePanel';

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
        <Button variant="outline" onClick={() => navigate('/leave')}>Back to the list</Button>
      </div>
    );
  }

  const when = r.toDate !== r.fromDate ? `${fmtDate(dayDate(r.fromDate))} – ${fmtDate(dayDate(r.toDate))}` : fmtDate(dayDate(r.fromDate));
  const busy = decide.isPending || cancel.isPending;

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <Button asChild variant="ghost" size="sm"><Link to="/leave"><ChevronLeft className="size-4" /> Leave &amp; Permission</Link></Button>

      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold tracking-tight">{r.requestNumber}</h1>
        <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-semibold">{KIND_LABEL[r.kind]}</span>
        <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_PILL[r.status] ?? ''}`}>{STATUS_LABEL[r.status] ?? r.status}</span>
      </div>

      <div className="grid gap-4 rounded-lg border bg-card p-5 sm:grid-cols-3">
        <Field label="Employee">{r.employeeName}{r.employeeId ? ` · ${r.employeeId}` : ''}</Field>
        <Field label="Reporting manager">{r.managerName}</Field>
        <Field label="Requested on">{fmtDateTime(r.createdAt)}{r.createdByName && r.createdByName !== r.employeeName ? ` by ${r.createdByName}` : ''}</Field>
        {r.kind === 'LEAVE' ? (
          <>
            <Field label="Leave type">{r.leaveType}</Field>
            <Field label="Dates">{when}</Field>
            <Field label="Duration">
              {r.days} day{r.days === 1 ? '' : 's'}{r.dayPart !== 'FULL' ? ` (${DAY_PARTS.find((p) => p.value === r.dayPart)?.label.toLowerCase()})` : ''}
            </Field>
          </>
        ) : (
          <>
            <Field label="Date">{when}</Field>
            <Field label="Time">{r.startTime} – {r.endTime}</Field>
            <Field label="Duration">{minutesText(r.minutes)}</Field>
          </>
        )}
        <div className="sm:col-span-3"><Field label="Reason"><span className="whitespace-pre-wrap">{r.reason}</span></Field></div>
      </div>

      {r.balance && (
        <BalancePanel balance={r.balance} title={`${r.employeeName}'s permission hours — ${monthName(r.balance.month)}`} />
      )}

      <div className="space-y-3 rounded-lg border bg-card p-5">
        <h2 className="font-semibold">Approval</h2>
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

        {(r.canDecide || r.canCancel) && (
          <div className="space-y-2 border-t pt-3">
            <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={1000}
              placeholder={r.canDecide ? 'Note (required to reject)' : 'Note (optional)'} />
            <div className="flex flex-wrap gap-2">
              {r.canDecide && (
                <>
                  <Button disabled={busy} onClick={() => decide.mutate(true)}><Check className="size-4" /> Approve</Button>
                  <Button variant="outline" className="text-red-700" disabled={busy || !note.trim()} title={note.trim() ? undefined : 'Write the reason in the note'}
                    onClick={() => decide.mutate(false)}><X className="size-4" /> Reject</Button>
                </>
              )}
              {r.canCancel && (
                <Button variant="ghost" className="ml-auto" disabled={busy} onClick={() => cancel.mutate()}>Cancel request</Button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
