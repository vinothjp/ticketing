import { useQuery } from '@tanstack/react-query';
import {
  BadgeCheck, CheckCircle2, Circle, ClipboardCheck, FilePlus2, FileText, Flag, Banknote, MessageSquareText,
  Pencil, RotateCcw, Send, ShieldCheck, ShieldX, UserCheck, Workflow, XCircle,
} from 'lucide-react';
import api from '../../../lib/api';
import { useDateFormat } from '@/lib/dateFormat';

interface HistoryEntry { id: string; type: string; summary: string; actorName?: string | null; createdAt: string }

const ICON: Record<string, typeof Circle> = {
  CREATED: FilePlus2,
  SENT_FOR_APPROVAL: Send,
  CUSTOMER_APPROVED: CheckCircle2,
  CUSTOMER_REJECTED: XCircle,
  REVIEWED: ClipboardCheck,
  AGENT_ASSIGNED: UserCheck,
  CHARGE_APPROVED: CheckCircle2,
  CHARGE_REJECTED: XCircle,
  FSD_SENT: FileText,
  FSD_APPROVED: CheckCircle2,
  FSD_REJECTED: XCircle,
  QUOTE_SENT: Banknote,
  QUOTE_APPROVED: CheckCircle2,
  QUOTE_REJECTED: XCircle,
  STAGE_CHANGED: Workflow,
  STATUS_CHANGED: Flag,
  UPDATED: Pencil,
  UAT_STARTED: BadgeCheck,
  UAT_CLOSED: BadgeCheck,
  TASK_REOPENED: RotateCcw,
  DEFECT_REOPENED: RotateCcw,
  CUSTOMER_REVIEWED: MessageSquareText,
  CAB_APPROVED: ShieldCheck,
  CAB_REJECTED: ShieldX,
  TICKET_APPROVED: CheckCircle2,
  TICKET_REJECTED: XCircle,
};

/**
 * A CR's audit history, newest first (client request) — `url` is the provider's
 * `api/change-requests/:id/history` (money entries withheld from non-Admins by
 * the server) or the customer's `api/my-change-requests/:id/history`.
 */
export default function CrHistory({ url }: { url: string }) {
  const { fmtDateTime } = useDateFormat();
  const { data: history = [], isLoading } = useQuery<HistoryEntry[]>({
    queryKey: ['cr-history', url],
    queryFn: async () => (await api.get(url)).data,
  });
  if (isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (!history.length) return <p className="text-sm text-muted-foreground">No history yet.</p>;
  return (
    <ol className="space-y-3">
      {/* The server sends it oldest first; the latest entry leads here. */}
      {[...history].reverse().map((h) => {
        const Icon = ICON[h.type] ?? Circle;
        return (
          <li key={h.id} className="flex gap-3">
            <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <Icon className="size-3.5" />
            </div>
            <div className="min-w-0">
              <div className="text-sm text-foreground">{h.summary}</div>
              <div className="text-xs text-muted-foreground">{h.actorName ? `${h.actorName} · ` : ''}{fmtDateTime(h.createdAt)}</div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
