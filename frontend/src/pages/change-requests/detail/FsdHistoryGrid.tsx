import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  CalendarClock, CircleDot, FileText, Hash, MessageSquare, MessageSquareReply, Paperclip, UserCheck, UserRound,
  type LucideIcon,
} from 'lucide-react';
import api from '../../../lib/api';
import { assetUrl } from '@/lib/assetUrl';
import { useDateFormat } from '@/lib/dateFormat';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';

interface FsdRow {
  id: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN';
  files: { fileName?: string | null; filePath?: string | null; url?: string | null }[];
  requestComment?: string | null;
  reason?: string | null;
  sentByName?: string | null;
  requestedAt: string;
  decidedByName?: string | null;
  decidedAt?: string | null;
}

const PILL: Record<FsdRow['status'], { label: string; cls: string }> = {
  PENDING: { label: 'PENDING', cls: 'bg-amber-500/15 text-amber-700 dark:text-amber-400' },
  APPROVED: { label: 'APPROVED', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400' },
  REJECTED: { label: 'REJECTED', cls: 'bg-destructive/15 text-destructive' },
  WITHDRAWN: { label: 'WITHDRAWN', cls: 'bg-muted text-muted-foreground' },
};

/**
 * The FSD audit grid (client request; provider side, Admin + functional agent
 * — the server refuses anyone else): every FSD sent, oldest first, with the
 * files sent that time, both comments and the customer's decision.
 */
export default function FsdHistoryGrid({ crId }: { crId: string }) {
  const { fmtDateTime } = useDateFormat();
  const { data: rows = [] } = useQuery<FsdRow[]>({
    queryKey: ['cr-fsd-history', crId],
    queryFn: async () => (await api.get(`/api/change-requests/${crId}/fsd-history`)).data,
  });
  if (!rows.length) return null;

  const text = (v?: string | null) => (v?.trim()
    ? <span className="block max-w-56 truncate" title={v}>{v}</span>
    : <span className="text-muted-foreground">—</span>);

  return (
    <div className="space-y-2">
      <div className="text-sm font-semibold">FSD history</div>
      <div className="overflow-hidden rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/50 hover:bg-muted/50">
              <TableHead className="w-px border-r"><HeadLabel icon={Hash}>#</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={FileText}>FSD document</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={UserRound}>Sent by</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={CalendarClock}>Sent on</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={MessageSquare}>Sender comment</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={CircleDot}>Decision</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={UserCheck}>Decided by</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={CalendarClock}>Decided on</HeadLabel></TableHead>
              <TableHead><HeadLabel icon={MessageSquareReply}>Customer comment</HeadLabel></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r, i) => {
              const pill = PILL[r.status] ?? PILL.WITHDRAWN;
              return (
                <TableRow key={r.id}>
                  <TableCell className="font-mono text-xs text-muted-foreground">{i + 1}</TableCell>
                  <TableCell>
                    {r.files.length === 0 ? <span className="text-muted-foreground">—</span> : (
                      <div className="flex flex-col gap-1">
                        {r.files.map((f, j) => (
                          <a key={j} href={f.filePath ? assetUrl(f.filePath)! : f.url ?? '#'} target="_blank" rel="noreferrer"
                            className="flex max-w-48 items-center gap-1 text-sm text-primary hover:underline" title={f.fileName ?? f.url ?? ''}>
                            <Paperclip className="size-3 shrink-0" /><span className="truncate">{f.fileName ?? f.url}</span>
                          </a>
                        ))}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{r.sentByName || '—'}</TableCell>
                  <TableCell className="whitespace-nowrap">{fmtDateTime(r.requestedAt)}</TableCell>
                  <TableCell>{text(r.requestComment)}</TableCell>
                  <TableCell>
                    <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${pill.cls}`}>{pill.label}</span>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{r.decidedByName || '—'}</TableCell>
                  <TableCell className="whitespace-nowrap">{r.decidedAt ? fmtDateTime(r.decidedAt) : '—'}</TableCell>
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
