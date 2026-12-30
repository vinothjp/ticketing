import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MailCheck, Search, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import api from '../../lib/api';
import { cn } from '@/lib/utils';
import { useDateFormat } from '@/lib/dateFormat';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

interface WelcomeRow {
  id: string;
  name: string;
  companyCode: string | null;
  status: string;
  sending: boolean;
  admin: { name: string; email: string | null; welcomeSentAt: string | null };
}

/**
 * Send welcome emails (client request) — imported clients' customer admins are
 * welcomed from here, never by the import itself. An Admin sees every client
 * with a customer admin, an account manager only their own (the server decides).
 * Nothing ticked sends to every client *shown* (the search narrows it) not yet
 * sent one, and a send to more than one client asks first (client request —
 * a search for one client, sent without ticking it, used to reach every client
 * not yet welcomed). Each email carries a new temporary password, which
 * replaces the admin's current one.
 */
export default function WelcomeEmailsButton({ isAdmin }: { isAdmin: boolean }) {
  const qc = useQueryClient();
  const { fmtDateTime } = useDateFormat();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  // A send to more than one client waits for a second click.
  const [confirming, setConfirming] = useState(false);

  const { data: rows = [] } = useQuery<WelcomeRow[]>({
    queryKey: ['welcome-emails'],
    queryFn: async () => (await api.get('/api/customer-companies/welcome-emails')).data,
    // While sends are going out, keep the list's statuses moving.
    refetchInterval: (query) => (open && (query.state.data ?? []).some((r) => r.sending) ? 3000 : false),
  });

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return rows;
    return rows.filter((r) => [r.name, r.companyCode, r.admin.name, r.admin.email].some((v) => v?.toLowerCase().includes(t)));
  }, [rows, q]);
  // With nothing ticked: the clients on screen not sent one yet — so a search narrows the send.
  const notSent = shown.filter((r) => !r.admin.welcomeSentAt && r.admin.email);
  const targets = picked.size ? rows.filter((r) => picked.has(r.id)) : notSent;
  const resends = targets.filter((r) => r.admin.welcomeSentAt).length;

  const send = useMutation({
    // Always the exact clients — never "everyone not sent", which the server reads an empty list as.
    mutationFn: async () => (await api.post('/api/customer-companies/welcome-emails', {
      companyIds: targets.map((r) => r.id),
    })).data as { queued: number; skipped: number },
    onSuccess: (res) => {
      setConfirming(false);
      toast.success(`${res.queued} welcome email${res.queued === 1 ? '' : 's'} on the way — about one a second`);
      setPicked(new Set());
      qc.invalidateQueries({ queryKey: ['welcome-emails'] });
    },
    onError: (e: any) => { setConfirming(false); toast.error(e.response?.data?.message || 'Could not send the welcome emails'); },
  });
  const clickSend = () => { if (targets.length > 1 && !confirming) setConfirming(true); else send.mutate(); };

  // An account manager with no clients of their own has nothing to send.
  if (!isAdmin && rows.length === 0) return null;

  const toggle = (id: string) => {
    setConfirming(false);
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const allShownPicked = shown.length > 0 && shown.every((r) => picked.has(r.id));

  return (
    <>
      <Button variant="outline" onClick={() => { setOpen(true); setQ(''); setPicked(new Set()); setConfirming(false); qc.invalidateQueries({ queryKey: ['welcome-emails'] }); }}>
        <MailCheck className="size-4" /> Send welcome emails
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[calc(100svh-2rem)] w-[calc(100vw-2rem)] flex-col overflow-hidden sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Send welcome emails</DialogTitle>
            <DialogDescription>
              Sends each client&apos;s customer admin their sign-in details. Tick the clients to send to — with none
              ticked it goes to every client shown below not sent one yet (search to narrow it). Each email carries a new temporary password.
            </DialogDescription>
          </DialogHeader>

          <div className="relative">
            <Search className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={(e) => { setQ(e.target.value); setConfirming(false); }} placeholder="Search client, code, admin or email…" className="pl-8" />
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto rounded-lg border">
            {rows.length === 0 ? (
              <p className="p-6 text-center text-sm text-muted-foreground">No client has a customer admin yet.</p>
            ) : (
              <>
                <label className="flex cursor-pointer items-center gap-3 border-b bg-muted/50 px-3 py-2 text-xs font-semibold text-muted-foreground">
                  <Checkbox
                    checked={allShownPicked}
                    onCheckedChange={() => {
                      setConfirming(false);
                      setPicked((prev) => {
                        const next = new Set(prev);
                        for (const r of shown) { if (allShownPicked) next.delete(r.id); else next.add(r.id); }
                        return next;
                      });
                    }}
                  />
                  {shown.length === rows.length ? `All ${rows.length} clients` : `All ${shown.length} shown`}
                </label>
                {shown.map((r) => (
                  <label key={r.id} className={cn('flex cursor-pointer items-center gap-3 border-b px-3 py-2 last:border-b-0 hover:bg-accent/40', !r.admin.email && 'cursor-not-allowed opacity-60')}>
                    <Checkbox checked={picked.has(r.id)} disabled={!r.admin.email} onCheckedChange={() => toggle(r.id)} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-foreground" title={r.name}>
                        {r.name}{r.companyCode && <span className="ml-1.5 text-xs font-normal text-muted-foreground">{r.companyCode}</span>}
                      </div>
                      <div className="truncate text-xs text-muted-foreground" title={r.admin.email ?? ''}>
                        {r.admin.name} · {r.admin.email ?? 'no email'}
                      </div>
                    </div>
                    <span className={cn(
                      'shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap',
                      r.sending ? 'border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300'
                        : r.admin.welcomeSentAt ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                          : 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
                    )}>
                      {r.sending ? 'Sending…' : r.admin.welcomeSentAt ? `Sent ${fmtDateTime(r.admin.welcomeSentAt)}` : 'Not sent'}
                    </span>
                  </label>
                ))}
                {shown.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">No client matches that.</p>}
              </>
            )}
          </div>

          {resends > 0 && (
            <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-300">
              <TriangleAlert className="mt-px size-3.5 shrink-0" />
              {resends} of these {resends === 1 ? 'was' : 'were'} already sent a welcome — sending again replaces
              {resends === 1 ? ' that admin’s' : ' those admins’'} password with the new temporary one.
            </p>
          )}

          <DialogFooter className="items-center sm:justify-between">
            {confirming ? (
              <span className="text-sm font-medium text-amber-700 dark:text-amber-300">
                Send welcome emails to {targets.length} clients? Each admin gets a new temporary password.
              </span>
            ) : (
              <span className="text-xs text-muted-foreground">
                {picked.size ? `${picked.size} ticked` : `None ticked — goes to the ${notSent.length} shown not sent yet`}
              </span>
            )}
            <div className="flex shrink-0 gap-2">
              <Button variant="outline" onClick={() => (confirming ? setConfirming(false) : setOpen(false))}>
                {confirming ? 'Cancel' : 'Close'}
              </Button>
              <Button disabled={targets.length === 0 || send.isPending} onClick={clickSend}>
                {send.isPending ? 'Sending…' : confirming ? `Yes, send to ${targets.length}` : `Send to ${targets.length}`}
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
