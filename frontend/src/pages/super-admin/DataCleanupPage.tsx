import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import api from '@/lib/api';
import { cn } from '@/lib/utils';

interface Item {
  key: string;
  label: string;
  detail: string;
  phrase: string;
  requires: string[];
  count: number;
}

/**
 * Clears an organization's data, item by item. Nothing is chosen to begin with,
 * each chosen item is confirmed on its own by typing its phrase (client
 * request), and the server backs the database up before it deletes anything.
 */
export default function DataCleanupPage() {
  const qc = useQueryClient();
  const [orgId, setOrgId] = useState('');
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  // The confirmation walk: which chosen item is being asked about; `chosen.size` is the password step.
  const [step, setStep] = useState<number | null>(null);
  const [typed, setTyped] = useState('');
  const [confirmations, setConfirmations] = useState<Record<string, string>>({});
  const [password, setPassword] = useState('');
  const [result, setResult] = useState<{ backup: string; removed: { label: string; count: number }[] } | null>(null);

  const { data: organizations = [] } = useQuery<{ id: string; name: string }[]>({
    queryKey: ['cleanup-organizations'],
    queryFn: async () => (await api.get('/api/super-admin/data-cleanup')).data,
  });
  const org = organizations.find((o) => o.id === orgId) ?? (organizations.length === 1 ? organizations[0] : undefined);
  const { data: items = [] } = useQuery<Item[]>({
    queryKey: ['cleanup-summary', org?.id],
    queryFn: async () => (await api.get(`/api/super-admin/data-cleanup/${org!.id}`)).data,
    enabled: !!org,
  });

  const queue = items.filter((i) => chosen.has(i.key));
  const labelOf = (key: string) => items.find((i) => i.key === key)?.label ?? key;
  const missing = (i: Item) => i.requires.filter((r) => !chosen.has(r) && (items.find((x) => x.key === r)?.count ?? 0) > 0);
  const blocked = queue.filter((i) => missing(i).length);

  const close = () => { setStep(null); setTyped(''); setConfirmations({}); setPassword(''); };

  const run = useMutation({
    mutationFn: async () =>
      (await api.post(`/api/super-admin/data-cleanup/${org!.id}`, {
        items: queue.map((i) => i.key),
        confirmations,
        password,
      })).data,
    onSuccess: (data) => {
      setResult(data);
      setChosen(new Set());
      close();
      toast.success('Data cleared');
      qc.invalidateQueries({ queryKey: ['cleanup-summary'] });
      qc.invalidateQueries({ queryKey: ['db-backups'] });
    },
    onError: (e: { response?: { data?: { message?: string | string[] } } }) => {
      const message = e.response?.data?.message;
      toast.error(Array.isArray(message) ? message.join(', ') : message || 'Cleanup failed — nothing was deleted');
    },
  });

  const toggle = (key: string) => {
    setResult(null);
    setChosen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const current = step !== null ? queue[step] : undefined;
  const confirmCurrent = () => {
    if (!current || typed.trim() !== current.phrase) return;
    setConfirmations((c) => ({ ...c, [current.key]: current.phrase }));
    setTyped('');
    setStep((s) => (s ?? 0) + 1);
  };

  return (
    <div className="max-w-3xl">
      <h1 className="mb-1 text-2xl font-bold text-foreground">Data Cleanup</h1>
      <p className="mb-4 text-sm text-muted-foreground">
        Permanently deletes the data you tick, for one organization. A database backup is taken first. Admin logins,
        products, templates, option lists and settings are always kept; uploaded files of deleted records are removed and
        are not in the backup.
      </p>

      <label className="mb-4 block text-sm">
        <span className="mb-1 block text-xs text-muted-foreground">Organization</span>
        <select
          value={org?.id ?? ''}
          onChange={(e) => { setOrgId(e.target.value); setChosen(new Set()); setResult(null); }}
          className="h-9 w-full max-w-xs rounded-md border bg-background px-3 text-sm"
        >
          <option value="" disabled>Select organization</option>
          {organizations.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      </label>

      {org && (
        <>
          <div className="divide-y rounded-lg border">
            {items.map((i) => (
              <label key={i.key} className={cn('flex cursor-pointer items-start gap-3 p-3', chosen.has(i.key) && 'bg-destructive/5')}>
                <input type="checkbox" className="mt-1 size-4" checked={chosen.has(i.key)} onChange={() => toggle(i.key)} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-foreground">{i.label}</span>
                  <span className="block text-xs text-muted-foreground">{i.detail}</span>
                  {chosen.has(i.key) && missing(i).length > 0 && (
                    <span className="mt-1 block text-xs font-medium text-destructive">
                      Also tick: {missing(i).map(labelOf).join(', ')}
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-sm font-semibold tabular-nums">{i.count}</span>
              </label>
            ))}
          </div>
          <div className="mt-3 flex justify-end">
            <Button
              variant="destructive"
              disabled={!queue.length}
              onClick={() => {
                if (blocked.length) {
                  toast.error(`${blocked[0].label} also needs: ${missing(blocked[0]).map(labelOf).join(', ')}`);
                  return;
                }
                setConfirmations({});
                setStep(0);
              }}
            >
              <Trash2 className="size-4" /> Review and delete ({queue.length})
            </Button>
          </div>
        </>
      )}

      {result && (
        <div className="mt-4 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm">
          <p className="font-medium text-foreground">Cleared: {result.removed.map((r) => `${r.label} (${r.count})`).join(', ')}</p>
          <p className="text-muted-foreground">Backup taken before deleting: {result.backup}</p>
        </div>
      )}

      <Dialog open={step !== null} onOpenChange={(o) => { if (!o && !run.isPending) close(); }}>
        <DialogContent>
          {current ? (
            <form onSubmit={(e) => { e.preventDefault(); confirmCurrent(); }} className="space-y-3">
              <DialogHeader>
                <DialogTitle>Confirm {current.label} ({(step ?? 0) + 1} of {queue.length})</DialogTitle>
              </DialogHeader>
              <p className="flex gap-2 text-sm text-foreground">
                <AlertTriangle className="size-4 shrink-0 text-destructive" />
                <span>
                  <strong>{current.count}</strong> record(s) of {org?.name} will be deleted. {current.detail}
                </span>
              </p>
              <label className="block text-sm">
                <span className="mb-1 block text-muted-foreground">Type <strong>{current.phrase}</strong> to confirm</span>
                <Input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} />
              </label>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={close}>Cancel</Button>
                <Button type="submit" variant="destructive" disabled={typed.trim() !== current.phrase}>Confirm</Button>
              </DialogFooter>
            </form>
          ) : (
            <form onSubmit={(e) => { e.preventDefault(); if (password) run.mutate(); }} className="space-y-3">
              <DialogHeader><DialogTitle>Delete now</DialogTitle></DialogHeader>
              <p className="text-sm text-foreground">
                Confirmed for {org?.name}: {queue.map((i) => `${i.label} (${i.count})`).join(', ')}. This cannot be undone
                from the application.
              </p>
              <label className="block text-sm">
                <span className="mb-1 block text-muted-foreground">Your password</span>
                <Input type="password" autoFocus autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </label>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={close} disabled={run.isPending}>Cancel</Button>
                <Button type="submit" variant="destructive" disabled={!password || run.isPending}>
                  {run.isPending ? 'Backing up and deleting…' : 'Delete permanently'}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
