import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  Banknote, CalendarDays, CircleDot, FileText, MessageSquare, MessageSquareReply, Paperclip, UserRound,
  type LucideIcon,
} from 'lucide-react';
import api from '../../../lib/api';
import { assetUrl } from '@/lib/assetUrl';
import { useDateFormat } from '@/lib/dateFormat';
import { formatMoney } from '@/lib/currencies';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

interface ApprovalRow {
  id: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN';
  files?: { fileName?: string | null; filePath?: string | null; url?: string | null }[] | null;
  amount?: string | number | null;
  deliveryDate?: string | null;
  requestComment?: string | null;
  reason?: string | null;
  sentByName?: string | null;
  requestedAt: string;
  decidedByName?: string | null;
  decidedAt?: string | null;
}

const PILL: Record<ApprovalRow['status'], { label: string; cls: string }> = {
  PENDING: { label: 'PENDING', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-400' },
  APPROVED: { label: 'APPROVED', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400' },
  REJECTED: { label: 'REJECTED', cls: 'bg-destructive/15 text-destructive' },
  WITHDRAWN: { label: 'WITHDRAWN', cls: 'bg-muted text-muted-foreground' },
};

export type ApprovalKind = 'CHARGE' | 'FSD' | 'QUOTE';
const TITLE: Record<ApprovalKind, string> = {
  CHARGE: 'Charge acceptance history',
  FSD: 'FSD history',
  QUOTE: 'Commercial amount history',
};

/**
 * An approval's audit grid (client request — the same layout on every stage,
 * one row per time it was sent): what went with it (the FSD's files, the
 * amount), who sent it and when, both comments and the customer's decision.
 * Provider side: the FSD for Admin + functional agent, the charge and the
 * amount for Admins only (the server refuses anyone else); the customer sees
 * the same grids on their own CR screen.
 */
export default function ApprovalHistoryGrid({ crId, kind, side = 'provider' }: { crId: string; kind: ApprovalKind; side?: 'provider' | 'customer' }) {
  const { fmtDate, fmtDateTime, currency } = useDateFormat();
  const customer = side === 'customer';
  const { data: rows = [] } = useQuery<ApprovalRow[]>({
    queryKey: customer ? ['my-change-requests', crId, 'approval-history', kind] : ['cr-approval-history', crId, kind],
    queryFn: async () => (await api.get(`/api/${customer ? 'my-change-requests' : 'change-requests'}/${crId}/approval-history`, { params: { kind } })).data,
  });
  if (!rows.length) return null;

  const text = (v?: string | null) => (v?.trim()
    ? <span className="line-clamp-2 block min-w-32 max-w-72 whitespace-normal" title={v}>{v}</span>
    : <span className="text-muted-foreground">—</span>);

  return (
    <div className="space-y-2">
      <div className="text-sm font-semibold">{TITLE[kind]}</div>
      {/* Wide enough at full width; a narrow screen may scroll it sideways. */}
      <div className="overflow-x-auto rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/50 hover:bg-muted/50">
              <TableHead className="w-px border-r"><span className="text-xs font-semibold text-muted-foreground">#</span></TableHead>
              {kind === 'FSD' && <TableHead className="border-r"><HeadLabel icon={FileText}>FSD document</HeadLabel></TableHead>}
              {kind === 'QUOTE' && <TableHead className="border-r"><HeadLabel icon={Banknote}>Amount</HeadLabel></TableHead>}
              {kind === 'QUOTE' && <TableHead className="border-r"><HeadLabel icon={CalendarDays}>Agreed delivery date</HeadLabel></TableHead>}
              <TableHead className="border-r"><HeadLabel icon={UserRound}>Sent</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={MessageSquare}>Provider's comment</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={CircleDot}>Decision</HeadLabel></TableHead>
              <TableHead><HeadLabel icon={MessageSquareReply}>{customer ? 'Your comment' : 'Customer comment'}</HeadLabel></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r, i) => {
              const pill = PILL[r.status] ?? PILL.WITHDRAWN;
              return (
                <TableRow key={r.id}>
                  <TableCell className="border-r font-mono text-xs text-muted-foreground">{i + 1}</TableCell>
                  {kind === 'FSD' && <TableCell className="border-r">
                    {!r.files?.length ? <span className="text-muted-foreground">—</span> : (
                      <div className="flex flex-col gap-1">
                        {r.files.map((f, j) => (
                          <a key={j} href={f.filePath ? assetUrl(f.filePath)! : f.url ?? '#'} target="_blank" rel="noreferrer"
                            className="flex max-w-48 items-center gap-1 text-sm text-primary hover:underline" title={f.fileName ?? f.url ?? ''}>
                            <Paperclip className="size-3 shrink-0" /><span className="truncate">{f.fileName ?? f.url}</span>
                          </a>
                        ))}
                      </div>
                    )}
                  </TableCell>}
                  {kind === 'QUOTE' && <TableCell className="whitespace-nowrap border-r font-semibold">{r.amount != null ? formatMoney(Number(r.amount), currency) : '—'}</TableCell>}
                  {kind === 'QUOTE' && <TableCell className="whitespace-nowrap border-r">{r.deliveryDate ? fmtDate(r.deliveryDate) : '—'}</TableCell>}
                  {/* Who and when in one cell, two lines — so the grid needs no sideways scroll. */}
                  <TableCell className="whitespace-nowrap border-r">
                    <div>{r.sentByName || '—'}</div>
                    <div className="text-xs text-muted-foreground">{fmtDateTime(r.requestedAt)}</div>
                  </TableCell>
                  <TableCell className="border-r">{text(r.requestComment)}</TableCell>
                  <TableCell className="whitespace-nowrap border-r">
                    <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${pill.cls}`}>{pill.label}</span>
                    {r.decidedAt && (
                      <div className="mt-1 text-xs text-muted-foreground">{r.decidedByName ? `${r.decidedByName} · ` : ''}{fmtDateTime(r.decidedAt)}</div>
                    )}
                  </TableCell>
                  <TableCell>{text(r.reason)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function HeadLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold text-muted-foreground">
      <Icon className="size-3.5 shrink-0" />
      {children}
    </span>
  );
}
