import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import api from '../../../lib/api';
import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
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

/**
 * "Change module": moves the ticket to another module and hands it to that
 * module's functional head. Its own button, so it acts at once.
 */
export default function ChangeModuleControl({
  ticketId, ownership, disabled,
}: {
  ticketId: string;
  ownership: Ownership;
  /** Unsaved changes on the ticket — save or discard them first. */
  disabled: boolean;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [moduleId, setModuleId] = useState('');
  const picked = ownership.modules.find((m) => m.id === moduleId);

  const change = useMutation({
    mutationFn: () => api.post(`/api/tickets/${ticketId}/change-module`, { moduleId }),
    onSuccess: async () => {
      setOpen(false);
      toast.success(picked?.headName ? `Handed to ${picked.headName}` : 'Module changed');
      qc.invalidateQueries({ queryKey: ['tickets'] });
      // Handing the ticket over can end your own access to it.
      try {
        await api.get(`/api/tickets/${ticketId}`);
      } catch {
        navigate('/tickets');
        return;
      }
      for (const key of ['ticket-ownership', 'ticket-assignable', 'ticket-activity', 'ticket-tech']) {
        qc.invalidateQueries({ queryKey: [key, ticketId] });
      }
      qc.invalidateQueries({ queryKey: ['tickets', ticketId] });
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error changing module'),
  });

  if (!ownership.canChangeModule) return null;
  return (
    <>
      <button
        type="button"
        className="mt-0.5 text-xs font-medium text-primary hover:underline disabled:cursor-not-allowed disabled:opacity-50"
        disabled={disabled}
        title={disabled ? 'Save or discard your changes first' : undefined}
        onClick={() => { setModuleId(''); setOpen(true); }}
      >
        Change module
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Change module</DialogTitle></DialogHeader>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">New module</label>
            <Combobox
              value={moduleId}
              options={ownership.modules.map((m) => ({ value: m.id, label: m.name }))}
              onChange={(v) => { if (v) setModuleId(v); }}
              placeholder="Pick a module"
              maxRows={6}
            />
            {picked && (
              <p className="text-sm text-muted-foreground">
                {picked.headName
                  ? `The ticket will be handed to ${picked.headName}.`
                  : 'No functional consultant is set up for this module.'}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            <Button disabled={!picked?.headName || change.isPending} onClick={() => change.mutate()}>Change and hand over</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
