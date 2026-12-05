import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FileText, Paperclip } from 'lucide-react';
import api from '../../lib/api';
import { assetUrl } from '@/lib/assetUrl';
import { formatMoney } from '@/lib/currencies';
import { useDateFormat } from '@/lib/dateFormat';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { APPROVAL_LABEL, approvalText, approvalTone, type CrApproval } from './changeRequestMeta';

interface CrDoc { id: string; entityType: string; fileName?: string | null; filePath?: string | null; url?: string | null }

/**
 * The customer's half of the commercial flow: what is waiting for their
 * decision (accept the charge, approve the FSD, approve the amount), the
 * documents (their own requirement + the FSD) and the record of past decisions.
 */
export function CustomerApprovals({
  crId, approvals, fsdComments, amount,
}: { crId: string; approvals: CrApproval[]; fsdComments?: string | null; amount?: string | number | null }) {
  const qc = useQueryClient();
  const { currency, fmtDateTime } = useDateFormat();
  const [rejecting, setRejecting] = useState<CrApproval | null>(null);
  const [reason, setReason] = useState('');
  const pending = approvals.filter((a) => a.status === 'PENDING');
  const decided = approvals.filter((a) => a.status === 'APPROVED' || a.status === 'REJECTED');

  const decide = useMutation({
    mutationFn: (v: { id: string; decision: 'APPROVED' | 'REJECTED'; reason?: string }) =>
      api.post(`/api/my-change-requests/${crId}/approvals/${v.id}/decision`, { decision: v.decision, reason: v.reason }),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ['my-change-requests'] });
      setRejecting(null);
      setReason('');
      toast.success(v.decision === 'APPROVED' ? 'Approved' : 'Rejected — your provider has been told why');
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not record your decision'),
  });

  if (!approvals.length) return null;
  return (
    <Card>
      <CardHeader><CardTitle className="text-sm">Approvals</CardTitle></CardHeader>
      <CardContent className="space-y-3 pb-5">
        {pending.map((a) => (
          <div key={a.id} className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
            <div className="text-sm font-semibold text-foreground">{APPROVAL_LABEL[a.kind]} — awaiting your decision</div>
            <p className="mt-1 text-sm text-muted-foreground">
              {a.kind === 'CHARGE' && 'This change is chargeable. Accept so that the functional specification can be prepared; the amount follows for your approval.'}
              {a.kind === 'FSD' && 'Review the functional specification below and approve it.'}
              {a.kind === 'QUOTE' && <>Commercial amount: <span className="font-semibold text-foreground">{formatMoney(Number(a.amount ?? amount), currency)}</span>. Work starts once you approve it.</>}
            </p>
            {a.kind === 'FSD' && fsdComments && <p className="mt-2 whitespace-pre-wrap text-sm"><span className="text-muted-foreground">Comments: </span>{fsdComments}</p>}
            <div className="mt-3 flex gap-2">
              <Button size="sm" variant="outline" onClick={() => { setRejecting(a); setReason(''); }}>Reject</Button>
              <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: a.id, decision: 'APPROVED' })}>
                {a.kind === 'CHARGE' ? 'Accept' : 'Approve'}
              </Button>
            </div>
          </div>
        ))}
        {decided.length > 0 && (
          <ul className="space-y-1.5">
            {decided.map((a) => (
              <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
                <span className="text-foreground">
                  {APPROVAL_LABEL[a.kind]}
                  {a.kind === 'QUOTE' && a.amount != null && <span className="text-muted-foreground"> · {formatMoney(Number(a.amount), currency)}</span>}
                </span>
                <span className={approvalTone(a.status)}>{approvalText(a)}{a.decidedAt ? ` · ${fmtDateTime(a.decidedAt)}` : ''}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>

      <Dialog open={!!rejecting} onOpenChange={(o) => !o && setRejecting(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Reject — {rejecting ? APPROVAL_LABEL[rejecting.kind] : ''}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">Your provider will be told your reason.</p>
          <Textarea rows={4} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why are you rejecting it?" />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejecting(null)}>Cancel</Button>
            <Button variant="destructive" disabled={!reason.trim() || decide.isPending}
              onClick={() => rejecting && decide.mutate({ id: rejecting.id, decision: 'REJECTED', reason: reason.trim() })}>
              Reject &amp; notify
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

/** Their requirement documents and the FSD sent to them. */
export function CustomerDocuments({ crId }: { crId: string }) {
  const { data: docs = [] } = useQuery<CrDoc[]>({
    queryKey: ['my-change-requests', crId, 'attachments'],
    queryFn: async () => (await api.get(`/api/my-change-requests/${crId}/attachments`)).data,
  });
  const group = (t: string) => docs.filter((d) => d.entityType === t);
  const list = (items: CrDoc[]) => items.length === 0
    ? <p className="text-sm text-muted-foreground">None.</p>
    : (
      <div className="flex flex-wrap gap-2">
        {items.map((d) => (
          <a key={d.id} href={d.filePath ? assetUrl(d.filePath)! : d.url ?? '#'} target="_blank" rel="noreferrer"
            className="flex items-center gap-1 rounded-full border bg-background px-2.5 py-1 text-xs hover:bg-accent">
            {d.filePath ? <Paperclip className="size-3" /> : <FileText className="size-3" />} {d.fileName ?? d.url}
          </a>
        ))}
      </div>
    );
  return (
    <Card>
      <CardHeader><CardTitle className="text-sm">Documents</CardTitle></CardHeader>
      <CardContent className="grid gap-4 pb-5 sm:grid-cols-2">
        <div><div className="mb-1.5 text-xs text-muted-foreground">Your requirement</div>{list(group('requirement'))}</div>
        <div><div className="mb-1.5 text-xs text-muted-foreground">Functional specification</div>{list(group('fsd'))}</div>
      </CardContent>
    </Card>
  );
}
