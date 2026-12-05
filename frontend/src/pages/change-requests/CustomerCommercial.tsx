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
import { APPROVAL_LABEL, approvalText, approvalTone, type CrApproval } from './changeRequestMeta';
import { ApprovalComments } from './detail/CommercialPanels';

interface CrDoc { id: string; entityType: string; fileName?: string | null; filePath?: string | null; url?: string | null }

/**
 * The customer's half of the commercial flow, for one stage: what is waiting
 * for their decision there (accept the charge, approve the FSD, approve the
 * amount — `kinds`) and the record of past decisions. Rendered inside the
 * customer's stage panel, so it carries no card of its own.
 */
export function CustomerApprovals({
  crId, approvals: all, kinds, fsdComments, amount,
}: { crId: string; approvals: CrApproval[]; kinds: string[]; fsdComments?: string | null; amount?: string | number | null }) {
  const approvals = all.filter((a) => kinds.includes(a.kind));
  const qc = useQueryClient();
  const { currency, fmtDateTime } = useDateFormat();
  // One optional comment box per pending request, sent with either decision.
  const [comments, setComments] = useState<Record<string, string>>({});
  const pending = approvals.filter((a) => a.status === 'PENDING');
  const decided = approvals.filter((a) => a.status === 'APPROVED' || a.status === 'REJECTED');

  const decide = useMutation({
    mutationFn: (v: { id: string; decision: 'APPROVED' | 'REJECTED' }) =>
      api.post(`/api/my-change-requests/${crId}/approvals/${v.id}/decision`, { decision: v.decision, reason: comments[v.id]?.trim() || undefined }),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ['my-change-requests'] });
      setComments((c) => ({ ...c, [v.id]: '' }));
      toast.success(v.decision === 'APPROVED' ? 'Approved' : 'Rejected — your provider has been told');
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not record your decision'),
  });

  if (!approvals.length) return null;
  return (
    <div className="space-y-3">
        {pending.map((a) => (
          <div key={a.id} className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
            <div className="text-sm font-semibold text-foreground">{APPROVAL_LABEL[a.kind]} — awaiting your decision</div>
            <p className="mt-1 text-sm text-muted-foreground">
              {a.kind === 'CHARGE' && 'This change is chargeable. Accept so that the functional specification can be prepared; the amount follows for your approval.'}
              {a.kind === 'FSD' && 'Review the functional specification attached here and approve it.'}
              {a.kind === 'QUOTE' && <>Commercial amount: <span className="font-semibold text-foreground">{formatMoney(Number(a.amount ?? amount), currency)}</span>. Work starts once you approve it.</>}
            </p>
            {/* Older FSD requests kept their comment on the CR itself. */}
            {(a.requestComment?.trim() || (a.kind === 'FSD' && fsdComments)) && (
              <p className="mt-2 whitespace-pre-wrap text-sm"><span className="text-muted-foreground">Provider's comment: </span>{a.requestComment?.trim() || fsdComments}</p>
            )}
            <Textarea
              rows={2} className="mt-3 bg-background"
              value={comments[a.id] ?? ''}
              onChange={(e) => setComments((c) => ({ ...c, [a.id]: e.target.value }))}
              placeholder="Your comment (optional)"
            />
            <div className="mt-2 flex justify-end gap-2">
              <Button size="sm" variant="outline" disabled={decide.isPending} onClick={() => decide.mutate({ id: a.id, decision: 'REJECTED' })}>Reject</Button>
              <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: a.id, decision: 'APPROVED' })}>
                {a.kind === 'CHARGE' ? 'Accept' : 'Approve'}
              </Button>
            </div>
          </div>
        ))}
        {decided.length > 0 && (
          <ul className="space-y-2.5">
            {decided.map((a) => (
              <li key={a.id} className="text-sm">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="text-foreground">
                    {APPROVAL_LABEL[a.kind]}
                    {a.kind === 'QUOTE' && a.amount != null && <span className="text-muted-foreground"> · {formatMoney(Number(a.amount), currency)}</span>}
                  </span>
                  <span className={approvalTone(a.status)}>{approvalText(a)}{a.decidedAt ? ` · ${fmtDateTime(a.decidedAt)}` : ''}</span>
                </div>
                <ApprovalComments a={a} sentLabel="Provider's comment" replyLabel="Your comment" />
              </li>
            ))}
          </ul>
        )}
    </div>
  );
}

const useCrDocs = (crId: string) => useQuery<CrDoc[]>({
  queryKey: ['my-change-requests', crId, 'attachments'],
  queryFn: async () => (await api.get(`/api/my-change-requests/${crId}/attachments`)).data,
}).data ?? [];

/** The FSD files alone — shown on the Planning stage, beside its approval. */
export function FsdDocs({ crId }: { crId: string }) {
  const fsd = useCrDocs(crId).filter((d) => d.entityType === 'fsd');
  if (!fsd.length) return null;
  return <div><div className="mb-1.5 text-xs text-muted-foreground">Functional specification</div>{docList(fsd)}</div>;
}

const docList = (items: CrDoc[]) => items.length === 0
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

/** Their requirement documents and the FSD sent to them. */
export function CustomerDocuments({ crId }: { crId: string }) {
  const docs = useCrDocs(crId);
  const group = (t: string) => docs.filter((d) => d.entityType === t);
  const list = docList;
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
