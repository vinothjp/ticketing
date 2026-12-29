import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { ArrowRightLeft, Clock, XCircle } from 'lucide-react';
import api from '../../../lib/api';
import { useDateFormat } from '../../../lib/dateFormat';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

export interface Ownership {
  enabled: boolean;
  /** An Admin or the project manager — may pick the agent directly. */
  canReassign: boolean;
  /** The viewer is the functional head: they reassign to their own consultants only, never to nobody. */
  headReassign?: boolean;
  canChangeModule: boolean;
  modules: { id: string; name: string; headName: string | null }[];
  /** The functional head of the ticket's current product and module, if any. */
  headId: string | null;
}

export const useOwnership = (ticketId: string | undefined, isStaff: boolean) =>
  useQuery<Ownership>({
    queryKey: ['ticket-ownership', ticketId],
    queryFn: async () => (await api.get(`/api/tickets/${ticketId}/ownership`)).data,
    enabled: isStaff && !!ticketId,
  });

/** `GET api/tickets/:id/module-change` — who may change the module, how, and any request waiting. */
export interface ModuleChangeState {
  enabled: boolean;
  /** An Admin, the project manager or the account manager: changes it at once. Anyone else asks. */
  direct: boolean;
  canChange: boolean;
  /** Why the client can no longer ask (a task on the ticket has been assigned). */
  blockedReason: string | null;
  modules: { id: string; name: string; headName: string | null }[];
  /** Who decides a request, e.g. "Ravi (account manager) or Sita (project manager)". */
  deciderLabel: string | null;
  canDecide: boolean;
  pending: {
    id: string; fromModuleName: string | null; toModuleName: string; reason: string;
    requestedByName: string | null; requestedAt: string; mine: boolean;
  } | null;
  lastRejected: {
    toModuleName: string; decidedByName: string | null; decidedAt: string | null; decisionNote: string | null; mine: boolean;
  } | null;
}

export const useModuleChange = (ticketId: string | undefined) =>
  useQuery<ModuleChangeState>({
    queryKey: ['ticket-module-change', ticketId],
    queryFn: async () => (await api.get(`/api/tickets/${ticketId}/module-change`)).data,
    enabled: !!ticketId,
  });

/** Everything a module change can touch on the ticket screen. */
function useRefreshAfterModuleChange(ticketId: string) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  return async (handedOver: boolean) => {
    qc.invalidateQueries({ queryKey: ['tickets'] });
    if (handedOver) {
      // Handing the ticket over can end your own access to it.
      try {
        await api.get(`/api/tickets/${ticketId}`);
      } catch {
        navigate('/tickets');
        return;
      }
    }
    for (const key of ['ticket-module-change', 'ticket-ownership', 'ticket-assignable', 'ticket-activity', 'ticket-tech']) {
      qc.invalidateQueries({ queryKey: [key, ticketId] });
    }
    qc.invalidateQueries({ queryKey: ['tickets', ticketId] });
  };
}

/**
 * "Change module" under the ticket's Module field (client request, 2026-12-29).
 * An Admin, the project manager and the account manager move it at once and hand
 * it to that module's functional head; the agent, the functional head and the
 * client send a request with a reason, decided by the account manager or the
 * project manager. Its own button, so it acts at once.
 */
export default function ChangeModuleControl({
  ticketId, disabled,
}: {
  ticketId: string;
  /** Unsaved changes on the ticket — save or discard them first. */
  disabled: boolean;
}) {
  const { data: state } = useModuleChange(ticketId);
  const refresh = useRefreshAfterModuleChange(ticketId);
  const [open, setOpen] = useState(false);
  const [moduleId, setModuleId] = useState('');
  const [reason, setReason] = useState('');
  const picked = state?.modules.find((m) => m.id === moduleId);
  const direct = !!state?.direct;

  const change = useMutation({
    mutationFn: () => api.post(`/api/tickets/${ticketId}/module-change`, { moduleId, ...(direct ? {} : { reason: reason.trim() }) }),
    onSuccess: async (res) => {
      setOpen(false);
      if (res.data?.requested) {
        toast.success(`Module change sent to ${res.data.deciderLabel ?? 'the approver'} for approval`);
        await refresh(false);
      } else {
        toast.success(picked?.headName ? `Handed to ${picked.headName}` : 'Module changed');
        await refresh(true);
      }
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error changing module'),
  });

  if (!state) return null;
  if (state.pending) {
    return (
      <div className="mt-0.5 flex items-center gap-1 text-xs text-violet-700 dark:text-violet-300">
        <Clock className="size-3 shrink-0" />
        <span className="truncate" title={`Change to ${state.pending.toModuleName} waiting for approval`}>
          Change to {state.pending.toModuleName} waiting for approval
        </span>
      </div>
    );
  }
  if (state.blockedReason) {
    return <div className="mt-0.5 text-xs text-muted-foreground">{state.blockedReason}</div>;
  }
  if (!state.canChange) return null;
  return (
    <>
      <button
        type="button"
        className="mt-0.5 text-xs font-medium text-primary hover:underline disabled:cursor-not-allowed disabled:opacity-50"
        disabled={disabled}
        title={disabled ? 'Save or discard your changes first' : undefined}
        onClick={() => { setModuleId(''); setReason(''); setOpen(true); }}
      >
        Change module
      </button>
      {state.lastRejected?.mine && (
        <div className="mt-0.5 flex items-start gap-1 text-xs text-destructive">
          <XCircle className="mt-px size-3 shrink-0" />
          <span className="min-w-0">
            Change to {state.lastRejected.toModuleName} rejected
            {state.lastRejected.decidedByName ? ` by ${state.lastRejected.decidedByName}` : ''}
            {state.lastRejected.decisionNote ? `: ${state.lastRejected.decisionNote}` : ''}
          </span>
        </div>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Change module</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">New module</label>
              <Combobox
                value={moduleId}
                options={state.modules.map((m) => ({ value: m.id, label: m.name }))}
                onChange={(v) => { if (v) setModuleId(v); }}
                placeholder="Pick a module"
                maxRows={6}
              />
              {picked && direct && (
                <p className="text-sm text-muted-foreground">
                  {picked.headName
                    ? `The ticket will be handed to ${picked.headName}.`
                    : 'No functional consultant is set up for this module.'}
                </p>
              )}
            </div>
            {!direct && (
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Reason <span className="text-destructive">*</span></label>
                <Textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why should this ticket move to that module?" />
                <p className="text-xs text-muted-foreground">
                  The change needs approval from {state.deciderLabel ?? 'the approver'}. The ticket stays on its current module until then.
                </p>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            {direct ? (
              <Button disabled={!picked?.headName || change.isPending} onClick={() => change.mutate()}>Change and hand over</Button>
            ) : (
              <Button disabled={!picked || !reason.trim() || change.isPending} onClick={() => change.mutate()}>Send for approval</Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * A module change request waiting for a decision, above the tabs (the reopen
 * request bar's design). The account manager / project manager (or an Admin)
 * approves or rejects; whoever asked may withdraw; anyone else just reads it.
 */
export function ModuleChangeBar({ ticketId }: { ticketId: string }) {
  const { data: state } = useModuleChange(ticketId);
  const { fmtDateTime } = useDateFormat();
  const refresh = useRefreshAfterModuleChange(ticketId);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [note, setNote] = useState('');

  const approve = useMutation({
    mutationFn: () => api.post(`/api/tickets/${ticketId}/module-change/approve`),
    onSuccess: async () => { toast.success('Module changed'); await refresh(true); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error approving the module change'),
  });
  const reject = useMutation({
    mutationFn: () => api.post(`/api/tickets/${ticketId}/module-change/reject`, { reason: note.trim() }),
    onSuccess: async () => { setRejectOpen(false); toast.success('Module change rejected'); await refresh(false); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error rejecting the module change'),
  });
  const withdraw = useMutation({
    mutationFn: () => api.post(`/api/tickets/${ticketId}/module-change/withdraw`),
    onSuccess: async () => { toast.success('Request withdrawn'); await refresh(false); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error withdrawing the request'),
  });

  const p = state?.pending;
  if (!p) return null;
  const move = `${p.fromModuleName ?? 'no module'} → ${p.toModuleName}`;
  return (
    <div className="mb-5 rounded-lg border border-violet-500/30 bg-violet-500/10 px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 items-center gap-2 text-sm font-medium text-violet-700 dark:text-violet-300">
          {state.canDecide ? <ArrowRightLeft className="size-4 shrink-0" /> : <Clock className="size-4 shrink-0" />}
          <span>
            {state.canDecide
              ? `Module Change Approval · ${move}`
              : `${p.mine ? 'Module change requested' : `${p.requestedByName ?? 'Someone'} asked to change the module`} (${move}). Waiting for ${state.deciderLabel ?? 'approval'}.`}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {state.canDecide && (
            <>
              <Button size="sm" variant="outline" className="border-destructive/40 text-destructive hover:text-destructive" onClick={() => { setNote(''); setRejectOpen(true); }}>
                Reject
              </Button>
              <Button size="sm" onClick={() => approve.mutate()} disabled={approve.isPending}>
                Approve &amp; change
              </Button>
            </>
          )}
          {p.mine && (
            <Button size="sm" variant="outline" onClick={() => withdraw.mutate()} disabled={withdraw.isPending}>
              Withdraw request
            </Button>
          )}
        </div>
      </div>
      <div className="mt-1 pl-6 text-xs text-muted-foreground">
        {[
          p.requestedByName && `Requested by ${p.requestedByName}`,
          fmtDateTime(p.requestedAt),
          'The ticket stays on its current module until this is decided',
        ].filter(Boolean).join(' · ')}
      </div>
      <div className="mt-2.5 ml-6 rounded-md border bg-background px-3 py-2 text-sm whitespace-pre-wrap">
        <span className="font-medium">Reason: </span>{p.reason}
      </div>
      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Reject module change</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">
            The ticket stays on {p.fromModuleName ?? 'its current module'}. {p.requestedByName ?? 'Whoever asked'} sees the reason you give here.
          </p>
          <Textarea rows={4} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why is the change rejected?" />
          <DialogFooter>
            <Button variant="ghost" onClick={() => setRejectOpen(false)}>Cancel</Button>
            <Button variant="destructive" disabled={!note.trim() || reject.isPending} onClick={() => reject.mutate()}>Reject</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
