import { useEffect, useMemo, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CalendarDays, ChevronLeft, ChevronRight, GripVertical, Minus, Plus, Search, X } from 'lucide-react';
import api from '@/lib/api';
import { assetUrl } from '@/lib/assetUrl';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox } from '@/components/ui/combobox';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { hasDeploymentModel } from '@/components/DeploymentModelChoice';
import {
  hhmm, hoursText, layTask, overrunText, segmentsText, shiftDay, slotMinutesBetween, stepMinutes,
  type PlannedSegment, type PlannerBlock, type PlannerBoard, type PlannerColumn, type PlannerPiece, type PlannerStaff,
  type TechRosterRow,
} from './plannerMeta';

/**
 * A task waiting for its slot: a new one from Add task (created only once it is
 * dropped and confirmed — client request), or an existing one being re-planned
 * (no slot yet, or moved to another day).
 */
export interface PlannerDraft {
  kind: 'new' | 'replan';
  taskId?: string;
  title: string;
  description?: string | null;
  /** Its length in working minutes when it has one (a re-plan); else it lands as one slot. */
  minutes?: number | null;
  assigneeUserId: string;
  assigneeName: string;
  /** "New task" / "DEMO-T44 T-002". */
  label: string;
  /** The rows it may be dropped on (Add task's assignee list); omitted = anyone. */
  allowedAssignees?: string[];
}

/** Where a planned task lands: its row, first slot and length. */
export interface PlannerSlot { assigneeUserId: string; date: string; startMinute: number; minutes: number }

const PAGE = 20;
const FINISHED = (s: string) => s !== 'OPEN' && s !== 'IN_PROGRESS';
const PENDING = '__pending__';
type Drag = { kind: 'draft' } | { kind: 'ticket' } | { kind: 'pending' } | { kind: 'block'; block: PlannerBlock }
  | { kind: 'listTicket'; ticket: OpenTicket };

/** An open ticket in the Tickets list planner's right-hand list (`GET api/resource-planner/tickets`). */
export interface OpenTicket {
  id: string; ticketNumber: string; subject: string; description: string; priority: string; status: string;
  customerCompanyId: string | null; customerName: string | null;
  productId: string | null; productName: string | null; moduleId: string | null; moduleName: string | null;
  /** Who its tasks may go to; null = no limit the screen knows of (the server decides). */
  eligibleIds: string[] | null;
  /** Its technical assistance categories (empty with the switch off). */
  techCategories?: { value: string; label: string }[];
}
type Tip = { x: number; y: number; item: Item } | null;
/** What is being placed: Add task's draft, or a task planned from the ticket chip. */
type Pending = {
  source: 'draft' | 'ticket'; row: string; date: string; startMinute: number; minutes: number;
  /** From the Tickets list planner: the ticket the task is for (else the one the planner was opened from). */
  ticket?: OpenTicket;
};

/** A task as drawn on the viewed day: one piece per stretch between breaks. */
interface Item {
  key: string; row: string; pieces: PlannerPiece[]; block?: PlannerBlock;
  label: string; title: string; description?: string | null; status: string;
  thisTicket: boolean; overrunMinutes?: number | null; agentNames: string[];
  canMove: boolean; canResize: boolean; lockedReason?: string | null; technical?: boolean;
  startDate: string; startMinute: number; minutes: number; minutesBefore: number;
  continuesBefore: boolean; continuesAfter: boolean; when: string;
}


/**
 * The Resource planner (client request): every active staff member as a row,
 * the Organization template's slots as columns, each planned ticket task as a
 * block showing its ticket number (cut short, full text and the task's
 * description on hover). A task steps over breaks and runs on into the next
 * day. The ticket number in the header is dragged onto an employee's slot,
 * stretched by its right edge to the time the task needs, and the task's
 * details are asked for there; Add task's draft is placed the same way. A
 * block already there is moved — along its row, or onto another employee's
 * (a reassignment) — or stretched; the server decides who may.
 */
export default function ResourcePlannerDialog({
  open, onOpenChange, ticketId, ticketNumber, canCreate = false, usesTransports = false,
  draft, onConfirm, onChanged, initialDate, initialAt, ticketPicker = false, techMode = false, techCategory, inline = false,
}: {
  /** Shown in place on a page (the sidebar's Resource Planner screen) instead of as a window. */
  inline?: boolean;
  /** Open with "Assign to technical team" ticked (the Details tab's box, a technical task's re-plan). */
  techMode?: boolean;
  /** …on this category (else All tech departments). */
  techCategory?: string | null;
  /**
   * Opened from the Tickets list (client request): full screen, with a list of
   * open tickets on the right — filtered by customer and module — to drag onto
   * a consultant's slot, each creating a task on its ticket.
   */
  ticketPicker?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The ticket it was opened from — its agent may move anyone's block. */
  ticketId?: string;
  /** Shown as the draggable chip in the header when `canCreate`. */
  ticketNumber?: string;
  /** The viewer may raise tasks on this ticket from the planner. */
  canCreate?: boolean;
  /** The ticket's product is SAP S/4HANA — the planner's task form offers TR required. */
  usesTransports?: boolean;
  draft?: PlannerDraft | null;
  /** Add task's draft: called with the slot once it is placed and confirmed (it creates the task). */
  onConfirm?: (slot: PlannerSlot) => Promise<unknown>;
  /** After a block was moved or stretched, a re-plan saved or a task created. */
  onChanged?: () => void;
  initialDate?: string;
  /** Open on the day of this instant (a task's planned start) — the server knows the tenant's time zone. */
  initialAt?: string | null;
}) {
  const qc = useQueryClient();
  const [date, setDate] = useState<string | undefined>(initialDate);
  const [dept, setDept] = useState('');
  // Reporting manager (client request): narrows the rows to that manager and everyone beneath them, at every level.
  const [mgr, setMgr] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const [pending, setPending] = useState<Pending | null>(null);
  // An existing block picked for − / + (its length changed, then saved).
  const [edit, setEdit] = useState<{ block: PlannerBlock; minutes: number } | null>(null);
  // A stretch being dragged: the item and the length under the pointer.
  const [resize, setResize] = useState<{ key: string; minutes: number } | null>(null);
  const [form, setForm] = useState({ description: '', trRequired: false, techCategory: '' });
  // "Assign to technical team" (client request): the rows become the technical
  // roster — every category's lead, then each category's consultants, then the
  // product's Technical consultants and the client's Technical defaults.
  const [tech, setTech] = useState(techMode);
  const [techCat, setTechCat] = useState(techCategory ?? '');
  const [saving, setSaving] = useState(false);
  const [over, setOver] = useState<{ row: string; col: number; ok: boolean } | null>(null);
  const [tip, setTip] = useState<Tip>(null);
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const drag = useRef<Drag | null>(null);
  const heads = useRef<(HTMLDivElement | null)[]>([]);
  const replanSeeded = useRef(false);
  // The Tickets list planner's filters (client request).
  const [cust, setCust] = useState('');
  const [mod, setMod] = useState('');
  const [tq, setTq] = useState('');

  // Each opening starts afresh, on the day asked for.
  useEffect(() => {
    if (!open) return;
    setPending(null); setEdit(null); setResize(null); setDate(initialDate); setPage(0); setQ(''); setDept(''); setMgr(''); setOver(null);
    setForm({ description: '', trRequired: false, techCategory: '' });
    setCust(''); setMod(''); setTq('');
    setTech(techMode); setTechCat(techCategory ?? '');
    replanSeeded.current = false;
  }, [open, initialDate, draft?.taskId, draft?.kind, techMode, techCategory]);

  const board = useQuery<PlannerBoard>({
    queryKey: ['resource-planner', date ?? initialAt ?? 'today', ticketId ?? '', cust, mod, tech, techCat],
    queryFn: async () => (await api.get('/api/resource-planner', {
      params: {
        date, ticketId, at: date ? undefined : initialAt ?? undefined,
        // A customer picked in the ticket list narrows the rows to its consultants.
        customerCompanyId: ticketPicker && cust ? cust : undefined, moduleId: ticketPicker && cust && mod ? mod : undefined,
        // No customer picked: a non-Admin's rows are the people of the tickets they plan.
        mine: ticketPicker && !cust ? '1' : undefined,
        tech: tech ? '1' : undefined, category: tech && techCat ? techCat : undefined,
      },
    })).data,
    enabled: open,
  });
  const openTickets = useQuery<OpenTicket[]>({
    queryKey: ['resource-planner-tickets'],
    queryFn: async () => (await api.get('/api/resource-planner/tickets')).data,
    enabled: open && ticketPicker,
  });
  const allTickets = useMemo(() => openTickets.data ?? [], [openTickets.data]);
  const customers = useMemo(() => {
    const m = new Map<string, string>();
    for (const t of allTickets) if (t.customerCompanyId) m.set(t.customerCompanyId, t.customerName ?? 'Client');
    return [...m].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [allTickets]);
  const modulesOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const t of allTickets) {
      if (cust && t.customerCompanyId !== cust) continue;
      if (t.moduleId) m.set(t.moduleId, [t.productName, t.moduleName].filter(Boolean).join(' · '));
    }
    return [...m].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [allTickets, cust]);
  const listed = useMemo(() => {
    const needle = tq.trim().toLowerCase();
    return allTickets.filter((t) => (!cust || t.customerCompanyId === cust) && (!mod || t.moduleId === mod)
      && (!needle || `${t.ticketNumber} ${t.subject}`.toLowerCase().includes(needle)));
  }, [allTickets, cust, mod, tq]);
  const data = board.data;
  const day = data?.date ?? date ?? '';
  const pastDay = !!data && data.date < data.today;
  const cols: PlannerColumn[] = useMemo(() => data?.columns ?? [], [data]);
  const staffName = (id: string) => data?.staff.find((s) => s.id === id)?.name ?? 'the assignee';
  // The box is offered while there are categories to ask for and the viewer may
  // (the ticket's functional side and Admins); from the Tickets list, once a customer is picked.
  const techBox = data?.techBox;
  const techAvailable = !draft && !!techBox?.canAssign && techBox.categories.length > 0;
  // A technical task's re-plan (draft) keeps the roster too.
  const techOn = tech && !!data?.roster;

  // A re-plan of a task already on the board starts from where it is.
  useEffect(() => {
    if (!data || draft?.kind !== 'replan' || replanSeeded.current) return;
    replanSeeded.current = true;
    const b = data.blocks.find((x) => x.taskId === draft.taskId);
    if (b && b.assigneeUserId) {
      setPending({ source: 'draft', row: b.assigneeUserId, date: b.startDate, startMinute: b.startMinute, minutes: b.minutes });
    }
  }, [data, draft]);

  const pendingLayout = useMemo(() => {
    if (!pending || !cols.length) return null;
    const laid = layTask(cols, pending.date, pending.startMinute, pending.minutes);
    return 'error' in laid ? null : laid.segments;
  }, [pending, cols]);

  /** A layout's stretches on the viewed day, and what it lays before it. */
  const onDay = (segs: PlannedSegment[]) => ({
    pieces: segs.filter((g) => g.date === day).map((g) => ({ from: g.from, to: g.to })),
    before: segs.filter((g) => g.date < day).reduce((n, g) => n + g.to - g.from, 0),
    continuesBefore: segs[0]?.date < day,
    continuesAfter: segs[segs.length - 1]?.date > day,
  });

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    for (const b of data?.blocks ?? []) {
      if (!b.assigneeUserId) continue;
      // A re-planned task's own block gives way to its draft.
      if (draft?.kind === 'replan' && b.taskId === draft.taskId) continue;
      let pieces = b.pieces;
      let minutes = b.minutes;
      let flags = { continuesBefore: b.continuesBefore, continuesAfter: b.continuesAfter, before: b.minutesBefore };
      // Its length being changed (− / + or a stretch): drawn at the new length.
      const len = resize?.key === b.taskId ? resize.minutes : edit?.block.taskId === b.taskId ? edit.minutes : null;
      if (len && len !== b.minutes) {
        const laid = layTask(cols, b.startDate, b.startMinute, len);
        if (!('error' in laid)) {
          const d = onDay(laid.segments);
          pieces = d.pieces; minutes = len;
          flags = { continuesBefore: d.continuesBefore, continuesAfter: d.continuesAfter, before: d.before };
        }
      }
      if (!pieces.length) continue;
      out.push({
        key: b.taskId, row: b.assigneeUserId, pieces, block: b, label: b.ticketNumber, title: b.title,
        description: b.description, status: b.status, thisTicket: b.thisTicket, overrunMinutes: b.overrunMinutes,
        agentNames: b.agentNames, canMove: b.canMove && !pastDay, canResize: b.canResize && !pastDay,
        lockedReason: b.lockedReason, technical: b.technical, startDate: b.startDate, startMinute: b.startMinute, minutes,
        minutesBefore: flags.before, continuesBefore: flags.continuesBefore, continuesAfter: flags.continuesAfter,
        when: len && len !== b.minutes ? '' : b.when,
      });
    }
    if (pending && pendingLayout) {
      const len = resize?.key === PENDING ? resize.minutes : pending.minutes;
      const laid = len === pending.minutes ? { segments: pendingLayout } : layTask(cols, pending.date, pending.startMinute, len);
      if (!('error' in laid)) {
        const d = onDay(laid.segments);
        if (d.pieces.length) {
          out.push({
            key: PENDING, row: pending.row, pieces: d.pieces,
            label: pending.source === 'ticket' ? pending.ticket?.ticketNumber ?? ticketNumber ?? 'New task' : draft?.label ?? 'New task',
            title: pending.source === 'ticket' ? form.description.trim().split('\n')[0] || 'New task' : draft?.title ?? '',
            description: pending.source === 'ticket' ? form.description : draft?.description,
            status: 'OPEN', thisTicket: true, agentNames: [], canMove: !pastDay, canResize: !pastDay, technical: techOn,
            startDate: pending.date, startMinute: pending.startMinute, minutes: len, minutesBefore: d.before,
            continuesBefore: d.continuesBefore, continuesAfter: d.continuesAfter, when: segmentsText(laid.segments),
          });
        }
      }
    }
    return out;
    // `onDay` reads `day` only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, draft, pending, pendingLayout, resize, edit, cols, day, pastDay, ticketNumber, form.description, techOn]);

  const byRow = useMemo(() => {
    const m = new Map<string, Item[]>();
    for (const it of items) m.set(it.row, [...(m.get(it.row) ?? []), it]);
    return m;
  }, [items]);

  // Opened from a ticket, only the people its tasks may go to are rows (client
  // request): the client's consultants on the product and its defaults — and
  // whoever the task being planned is already with.
  const eligible = (id: string) => !data?.eligibleIds || data.eligibleIds.includes(id) || id === draft?.assigneeUserId;
  const departments = useMemo(
    () => [...new Set((data?.staff ?? []).filter((s) => eligible(s.id)).map((s) => s.department?.trim()).filter(Boolean) as string[])].sort(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, draft],
  );
  // Everyone beneath each person (Employee Master reporting lines, every level).
  const below = useMemo(() => {
    const kids = new Map<string, string[]>();
    for (const s of data?.staff ?? []) if (s.managerId) kids.set(s.managerId, [...(kids.get(s.managerId) ?? []), s.id]);
    const memo = new Map<string, Set<string>>();
    const walk = (id: string, seen = new Set<string>()): Set<string> => {
      if (memo.has(id)) return memo.get(id)!;
      const out = new Set<string>();
      for (const k of kids.get(id) ?? []) {
        if (seen.has(k)) continue;
        seen.add(k); out.add(k);
        for (const d of walk(k, seen)) out.add(d);
      }
      memo.set(id, out);
      return out;
    };
    return { kids, walk };
  }, [data]);
  // The Reporting manager filter's choices: an Admin gets every manager; anyone
  // else themselves and the managers beneath them (sub-managers), so a manager
  // can look at one sub-manager's team.
  const managers = useMemo(() => {
    const staff = data?.staff ?? [];
    const isManager = (id: string) => (below.kids.get(id)?.length ?? 0) > 0;
    const me = data?.viewer;
    const pool = !me || me.isAdmin
      ? staff.filter((s) => isManager(s.id))
      : staff.filter((s) => (s.id === me.id || below.walk(me.id).has(s.id)) && isManager(s.id));
    return pool.map((s) => ({ value: s.id, label: s.id === me?.id ? `${s.name} (you)` : s.name }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [data, below]);
  const mgrTeam = useMemo(() => (mgr ? new Set([mgr, ...below.walk(mgr)]) : null), [mgr, below]);
  const pinnedRow = draft?.assigneeUserId ?? null;
  const rosterOf = useMemo(() => new Map((data?.roster ?? []).map((r) => [r.userId, r])), [data]);
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    let all = data?.staff ?? [];
    // Technical rows keep the roster's order (leads first), not A–Z.
    if (data?.roster) {
      const at = new Map(data.roster.map((r, i) => [r.userId, i]));
      all = [...all].sort((a, b) => (at.get(a.id) ?? 1e6) - (at.get(b.id) ?? 1e6));
    }
    const list = all.filter((s) => eligible(s.id)).filter((s) =>
      (!dept || (s.department ?? '').trim() === dept)
      && (!mgrTeam || mgrTeam.has(s.id))
      && (!needle || `${s.name} ${s.username} ${s.employeeId ?? ''}`.toLowerCase().includes(needle)));
    // The assignee being planned for leads the list.
    if (pinnedRow) {
      const i = list.findIndex((s) => s.id === pinnedRow);
      if (i > 0) list.unshift(...list.splice(i, 1));
    }
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, dept, mgrTeam, q, pinnedRow, draft]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const shown = rows.slice(page * PAGE, page * PAGE + PAGE);
  useEffect(() => { if (page >= pages) setPage(0); }, [page, pages]);

  /** The length a dragged thing lands with on `col`. */
  const lengthFor = (d: Drag, col: PlannerColumn) => {
    const slot = col.to - col.from;
    if (d.kind === 'block') return d.block.minutes;
    if (d.kind === 'pending') return pending?.minutes ?? slot;
    if (d.kind === 'listTicket') return (pending?.ticket?.id === d.ticket.id ? pending.minutes : null) ?? slot;
    if (d.kind === 'draft') return (pending?.source === 'draft' ? pending.minutes : null) ?? draft?.minutes ?? slot;
    return (pending?.source === 'ticket' ? pending.minutes : null) ?? slot;
  };
  const sourceOf = (d: Drag) => (d.kind === 'ticket' || d.kind === 'listTicket' || (d.kind === 'pending' && pending?.source === 'ticket') ? 'ticket' : 'draft');
  /** The list ticket a drag carries — dragged from the list, or the placed one moved again. */
  const listTicketOf = (d: Drag) => (d.kind === 'listTicket' ? d.ticket : d.kind === 'pending' ? pending?.ticket : undefined);

  /** Is any of the row's other work on the viewed day inside these stretches? */
  const clashOn = (row: string, segs: PlannedSegment[], skip: string) => {
    const mine = segs.filter((g) => g.date === day);
    return (byRow.get(row) ?? []).find((it) => it.key !== skip && it.status !== 'CANCELLED'
      && it.pieces.some((p) => mine.some((g) => g.from < p.to && p.from < g.to)));
  };

  /** Why the dragged thing can't go to (row, col) — or '' when it can. */
  const refusal = (row: string, colIndex: number, d: Drag | null): string => {
    if (!d || !data) return 'Nothing is being dragged';
    if (pastDay) return 'This day has passed — pick today or a later day';
    const col = cols[colIndex];
    if (!col || col.kind !== 'slot') return 'Drop it on a slot';
    if ((d.kind === 'draft' || (d.kind === 'pending' && pending?.source === 'draft'))
      && draft?.allowedAssignees && !draft.allowedAssignees.includes(row)) {
      return `${staffName(row)} can't take this task — drop it on one of the people Add task offered`;
    }
    const lt = listTicketOf(d);
    if (techOn && lt && !lt.techCategories?.length) {
      return `${lt.ticketNumber} has no technical assistance categories on its product`;
    }
    if (!techOn && lt?.eligibleIds && !lt.eligibleIds.includes(row)) {
      return `${staffName(row)} isn't one of ${lt.customerName ?? 'the client'}'s consultants on ${lt.productName ?? 'this product'}`;
    }
    const laid = layTask(cols, day, col.from, lengthFor(d, col));
    if ('error' in laid) return laid.error;
    const clash = clashOn(row, laid.segments, d.kind === 'block' ? d.block.taskId : PENDING);
    if (clash) return `That time is taken by ${clash.label}${clash.block ? ` ${clash.block.taskCode}` : ''} — move that block to another slot first`;
    return '';
  };

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['resource-planner'] });
    qc.invalidateQueries({ queryKey: ['ticket-tasks'] });
    qc.invalidateQueries({ queryKey: ['ticket-task'] });
    qc.invalidateQueries({ queryKey: ['ticket-activity'] });
  };

  /** Saves a block's new place / length / row at once (a bump, a stretch, a reassignment). */
  const saveBlock = async (b: PlannerBlock, place: { date: string; startMinute: number; minutes: number; row?: string }) => {
    const toRow = place.row && place.row !== b.assigneeUserId ? place.row : undefined;
    try {
      const res = await api.patch(`/api/resource-planner/tasks/${b.taskId}`, {
        date: place.date, startMinute: place.startMinute, minutes: place.minutes, assigneeUserId: toRow, ticketId,
      });
      const tell = b.thisTicket ? '' : ' — its agent has been notified';
      toast.success(toRow
        ? `${b.ticketNumber} ${b.taskCode} moved to ${staffName(toRow)} — ${res.data.when}${tell}`
        : `${b.ticketNumber} ${b.taskCode} is now ${res.data.when}${tell}`);
      refresh();
      onChanged?.();
      return true;
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Could not change the block');
      refresh();
      return false;
    }
  };

  const onDragStart = (e: DragEvent, d: Drag) => {
    drag.current = d;
    setTip(null);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', d.kind === 'block' ? d.block.taskId : d.kind);
  };
  const onDragOver = (e: DragEvent, row: string, col: number) => {
    if (!drag.current) return;
    e.preventDefault();
    const ok = !refusal(row, col, drag.current);
    if (!over || over.row !== row || over.col !== col || over.ok !== ok) setOver({ row, col, ok });
  };
  const onDrop = async (e: DragEvent, row: string, colIndex: number) => {
    e.preventDefault();
    const d = drag.current;
    drag.current = null;
    setOver(null);
    const why = refusal(row, colIndex, d);
    if (why) { toast.error(why); return; }
    const col = cols[colIndex];
    if (d!.kind !== 'block') {
      setEdit(null);
      setPending({ source: sourceOf(d!), row, date: day, startMinute: col.from, minutes: lengthFor(d!, col), ticket: listTicketOf(d!) });
      return;
    }
    await saveBlock(d!.block, { date: day, startMinute: col.from, minutes: d!.block.minutes, row });
  };

  /** Stretching by the block's right edge: the slot under the pointer becomes its last. */
  const startResize = (e: ReactPointerEvent, it: Item) => {
    e.preventDefault();
    e.stopPropagation();
    setTip(null);
    const from = it.pieces[0].from;
    const firstCol = cols.findIndex((c) => c.kind === 'slot' && c.from === from);
    let latest = it.minutes;
    const lengthAt = (x: number) => {
      let i = heads.current.findIndex((h) => { const r = h?.getBoundingClientRect(); return !!r && x >= r.left && x < r.right; });
      if (i < 0) i = x < (heads.current[firstCol]?.getBoundingClientRect().left ?? 0) ? firstCol : cols.length - 1;
      while (i > firstCol && cols[i].kind !== 'slot') i--;
      i = Math.max(i, firstCol);
      return it.minutesBefore + slotMinutesBetween(cols, from, cols[i].to);
    };
    const move = (ev: PointerEvent) => {
      latest = lengthAt(ev.clientX);
      setResize((r) => (r?.minutes === latest ? r : { key: it.key, minutes: latest }));
    };
    const up = async () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (latest === it.minutes) { setResize(null); return; }
      if (it.key === PENDING) {
        const laid = layTask(cols, it.startDate, it.startMinute, latest);
        const clash = !('error' in laid) && clashOn(it.row, laid.segments, PENDING);
        if (clash) toast.error(`That time is taken by ${clash.label} — move that block first`);
        else setPending((p) => (p ? { ...p, minutes: latest } : p));
        setResize(null);
        return;
      }
      await saveBlock(it.block!, { date: it.startDate, startMinute: it.startMinute, minutes: latest });
      setResize(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  /** − / + one slot on the pending task or the picked block. */
  const step = (dir: 1 | -1) => {
    if (edit) {
      const b = edit.block;
      setEdit({ block: b, minutes: stepMinutes(cols, b.startDate, b.startMinute, edit.minutes, dir) });
    } else if (pending) {
      setPending({ ...pending, minutes: stepMinutes(cols, pending.date, pending.startMinute, pending.minutes, dir) });
    }
  };

  const confirm = async () => {
    if (!pending || !draft) return;
    const slot: PlannerSlot = { assigneeUserId: pending.row, date: pending.date, startMinute: pending.startMinute, minutes: pending.minutes };
    setSaving(true);
    try {
      if (draft.kind === 'new') {
        await onConfirm?.(slot);
      } else {
        const res = await api.patch(`/api/resource-planner/tasks/${draft.taskId}`, {
          date: slot.date, startMinute: slot.startMinute, minutes: slot.minutes,
          assigneeUserId: slot.assigneeUserId !== draft.assigneeUserId ? slot.assigneeUserId : undefined, ticketId,
        });
        toast.success(`${draft.label} planned for ${res.data.when}`);
        onChanged?.();
      }
      refresh();
      onOpenChange(false);
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Could not save the slot');
      refresh();
    } finally {
      setSaving(false);
    }
  };

  /** The ticket chip's task: created here, on the row and slot it was dropped on. */
  const createFromChip = async () => {
    const forTicket = pending?.ticket?.id ?? ticketId;
    if (!pending || !forTicket) return;
    if (!form.description.trim()) { toast.error('Describe the task'); return; }
    setSaving(true);
    try {
      const res = await api.post(`/api/tickets/${forTicket}/tasks`, {
        // One field describes a task (client request): the server derives its title from it.
        description: form.description.trim(),
        trRequired: (pendingTransports && form.trRequired) || undefined,
        assigneeUserId: pending.row,
        plan: { date: pending.date, startMinute: pending.startMinute, minutes: pending.minutes },
        // Technical team (client request): under this category, ticked on the ticket first if it isn't.
        techCategory: techOn ? pendingCategory || undefined : undefined,
      });
      const n = res.data?.taskNumber;
      toast.success(`${pending.ticket ? `${pending.ticket.ticketNumber} · ` : ''}Task ${n ? `T-${String(n).padStart(3, '0')} ` : ''}created for ${staffName(pending.row)}`);
      setPending(null);
      setForm({ description: '', trRequired: false, techCategory: '' });
      refresh();
      qc.invalidateQueries({ queryKey: ['tickets', forTicket] });
      qc.invalidateQueries({ queryKey: ['ticket-tech', forTicket] });
      onChanged?.();
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Could not create the task');
    } finally {
      setSaving(false);
    }
  };

  const saveEdit = async () => {
    if (!edit) return;
    setSaving(true);
    const ok = await saveBlock(edit.block, { date: edit.block.startDate, startMinute: edit.block.startMinute, minutes: edit.minutes });
    setSaving(false);
    if (ok) setEdit(null);
  };

  const pickBlock = (it: Item) => {
    if (!it.block || !it.canResize || pending) return;
    setEdit({ block: it.block, minutes: it.block.minutes });
  };

  const gridCols = `12rem ${cols.map((c) => (c.kind === 'break' ? '2.6rem' : 'minmax(4.4rem,1fr)')).join(' ')}`;
  const slotNos = slotNumbers(cols);
  const showChip = !draft && !ticketPicker && canCreate && !!ticketNumber;
  // TR required is offered for an S/4HANA ticket — the list ticket's own product, or the ticket the planner was opened from.
  const pendingTransports = pending?.ticket ? hasDeploymentModel(pending.ticket.productName) : usesTransports;
  const pendingNumber = pending?.ticket?.ticketNumber ?? ticketNumber;
  const pendingWhen = pending && pendingLayout ? segmentsText(pendingLayout) : '';
  const editWhen = edit ? (() => {
    const laid = layTask(cols, edit.block.startDate, edit.block.startMinute, edit.minutes);
    return 'error' in laid ? edit.block.when : segmentsText(laid.segments);
  })() : '';
  const chipPlaced = !!pending;
  // The categories a drop may go under: the ticket's, narrowed to the picked one
  // or to the departments of the person it landed on.
  const ticketCats = pending?.ticket ? pending.ticket.techCategories ?? [] : techBox?.categories ?? [];
  const personCats = pending ? rosterOf.get(pending.row)?.categories ?? [] : [];
  const catChoices = techCat
    ? ticketCats.filter((c) => c.value === techCat)
    : personCats.some((v) => ticketCats.some((c) => c.value === v))
      ? ticketCats.filter((c) => personCats.includes(c.value))
      : ticketCats;
  const pendingCategory = catChoices.length === 1 ? catChoices[0].value : form.techCategory;

  const lengthControl = (minutes: number) => (
    <span className="inline-flex items-center gap-1">
      <Button size="icon" variant="outline" className="size-7" title="One slot shorter" onClick={() => step(-1)}><Minus className="size-3.5" /></Button>
      <span className="min-w-16 text-center text-sm font-semibold tabular-nums">{hoursText(minutes)}</span>
      <Button size="icon" variant="outline" className="size-7" title="One slot longer" onClick={() => step(1)}><Plus className="size-3.5" /></Button>
    </span>
  );

  const body = (
      <>
        <DialogHeader className="flex-row flex-wrap items-center gap-3 space-y-0 pr-8 text-left">
          {inline
            ? <h1 className="shrink-0 text-lg leading-none font-semibold">Resource planner</h1>
            : <DialogTitle className="shrink-0">Resource planner</DialogTitle>}
          {showChip && (
            <div
              draggable={!pastDay}
              onDragStart={(e) => onDragStart(e, { kind: 'ticket' })}
              onDragEnd={() => { drag.current = null; setOver(null); }}
              title={pastDay ? 'Go to today or a later day to plan a task' : `Drag ${ticketNumber} onto an employee's free slot to plan a task`}
              data-planner-chip="ticket"
              className={`flex h-9 max-w-64 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-semibold text-primary-foreground shadow-sm ${pastDay ? 'opacity-40' : 'cursor-grab'}`}
            >
              <GripVertical className="size-4 shrink-0" />
              <span className="truncate">{ticketNumber}</span>
            </div>
          )}
          {draft && (
            <div
              draggable={!pastDay}
              onDragStart={(e) => onDragStart(e, { kind: 'draft' })}
              onDragEnd={() => { drag.current = null; setOver(null); }}
              title={draft.title}
              data-planner-chip="draft"
              className={`flex h-9 max-w-72 items-center gap-1.5 rounded-md bg-amber-400 px-3 text-sm font-semibold text-amber-950 shadow-sm ${chipPlaced || pastDay ? 'opacity-40' : 'cursor-grab'}`}
            >
              <GripVertical className="size-4 shrink-0" />
              <span className="truncate">{draft.label} · {draft.title}</span>
            </div>
          )}
          {(showChip || draft || ticketPicker) && (
            <p className="min-w-0 flex-1 text-xs text-muted-foreground">
              {draft
                ? <>Drag it onto <b className="text-foreground">{draft.assigneeName}</b>&apos;s free slot{draft.allowedAssignees ? ' (or another person Add task offered)' : ''}, then drag its right edge to the time it needs.</>
                : ticketPicker
                  ? <>Pick a customer (and module) on the right, drag one of its open tickets onto a consultant&apos;s free slot, drag its right edge to the time the task needs, then fill in the task.</>
                  : <>Drag the ticket number onto an employee&apos;s free slot, drag its right edge to the time the task needs, then fill in the task.</>}
              {data?.canBump && <> A slot is taken? Drag that block somewhere else first.</>}
            </p>
          )}
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <Button size="icon" variant="outline" className="size-9" title="Previous day" onClick={() => day && setDate(shiftDay(day, -1))}>
              <ChevronLeft className="size-4" />
            </Button>
            <div className="relative">
              <CalendarDays className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input type="date" className="w-44 pl-8" value={day} onChange={(e) => e.target.value && setDate(e.target.value)} />
            </div>
            <Button size="icon" variant="outline" className="size-9" title="Next day" onClick={() => day && setDate(shiftDay(day, 1))}>
              <ChevronRight className="size-4" />
            </Button>
            {data && data.date !== data.today && (
              <Button size="sm" variant="ghost" onClick={() => setDate(data.today)}>Today</Button>
            )}
          </div>
          {(techAvailable || (ticketPicker && !cust && data?.techEnabled)) && (
            <div className="flex items-center gap-2" data-planner-tech>
              <label
                title={techAvailable ? 'Show the technical team as rows and plan a technical assistance task' : 'Pick a customer first'}
                className={`flex h-9 items-center gap-2 rounded-md border px-3 text-sm ${tech && techAvailable ? 'border-violet-500 bg-violet-50 font-semibold text-violet-900 dark:bg-violet-950/40 dark:text-violet-100' : ''} ${techAvailable ? 'cursor-pointer' : 'cursor-not-allowed opacity-50'}`}
              >
                <Checkbox
                  checked={tech && techAvailable}
                  disabled={!techAvailable}
                  onCheckedChange={(v) => { setTech(v === true); setPending(null); setEdit(null); setPage(0); }}
                />
                Assign to technical team
              </label>
              {tech && techAvailable && (
                <div className="w-52">
                  <Combobox
                    value={techCat}
                    options={[{ value: '', label: 'All tech departments' }, ...techBox!.categories]}
                    onChange={(v) => { if (v === techCat) return; setTechCat(v); setPending(null); setPage(0); }}
                    placeholder="All tech departments"
                    maxRows={7}
                  />
                </div>
              )}
            </div>
          )}
          <div className="relative w-56">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input className="pl-8" placeholder="Search employee" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} />
          </div>
          <div className="w-44">
            <Combobox
              value={dept}
              options={[{ value: '', label: 'All departments' }, ...departments.map((d) => ({ value: d, label: d }))]}
              onChange={(v) => { setDept(v); setPage(0); }}
              placeholder="All departments"
              maxRows={6}
            />
          </div>
          <div className="w-52">
            <Combobox
              value={mgr}
              options={[{ value: '', label: 'All managers' }, ...managers]}
              onChange={(v) => { if (v === mgr) return; setMgr(v); setPage(0); }}
              placeholder="All managers"
              maxRows={7}
            />
          </div>
          <span className="ml-auto text-xs text-muted-foreground">
            {pastDay ? 'A past day — read only' : `${rows.length} ${techOn ? 'technical consultant' : data?.eligibleIds ? 'consultant' : 'employee'}${rows.length === 1 ? '' : 's'}`}
          </span>
        </div>

        <div className="flex min-h-0 flex-1 gap-3">
          <div className="min-h-0 min-w-0 flex-1 overflow-auto rounded-lg border">
            {board.isLoading || !data ? (
              <p className="p-6 text-sm text-muted-foreground">Loading…</p>
            ) : (
              <div className="grid min-w-max text-sm" style={{ gridTemplateColumns: gridCols }}>
                <div className="sticky left-0 top-0 z-30 flex items-center border-b border-r bg-muted px-3 py-2 text-xs font-medium text-muted-foreground">Employee</div>
                {cols.map((c, i) => (
                  <div key={i} ref={(el) => { heads.current[i] = el; }}
                    className={`sticky top-0 z-20 border-b border-r px-2 py-1.5 text-xs ${c.kind === 'break' ? 'bg-muted text-center text-muted-foreground' : 'bg-muted'}`}>
                    {c.kind === 'break'
                      ? <span className="block truncate" title={`${c.label} ${hhmm(c.from)}–${hhmm(c.to)}`}>{c.label}</span>
                      : <><span className="block font-semibold text-foreground">Slot {slotNos[i]}</span><span className="text-muted-foreground">{c.label}</span></>}
                  </div>
                ))}

                {shown.map((s) => (
                  <PlannerRow
                    key={s.id}
                    staff={s}
                    cols={cols}
                    items={byRow.get(s.id) ?? []}
                    pinned={s.id === pinnedRow}
                    roster={techOn ? rosterOf.get(s.id) : undefined}
                    over={over?.row === s.id ? over : null}
                    hoverKey={hoverKey}
                    pickedKey={edit?.block.taskId ?? null}
                    onDragOver={onDragOver}
                    onDrop={onDrop}
                    onDragLeave={() => setOver(null)}
                    onDragStartItem={(e, it) => onDragStart(e, it.key === PENDING ? { kind: 'pending' } : { kind: 'block', block: it.block! })}
                    onDragEnd={() => { drag.current = null; setOver(null); }}
                    onHover={(t) => { setTip(t); setHoverKey(t?.item.key ?? null); }}
                    onResizeStart={startResize}
                    onPick={pickBlock}
                  />
                ))}
                {shown.length === 0 && (
                  <div className="col-span-full p-6 text-sm text-muted-foreground">
                    {techOn && data.eligibleIds && !data.eligibleIds.length
                      ? 'No technical consultants are set up for these categories on the client product or the Products screen.'
                      : data.eligibleIds && !data.eligibleIds.length
                      ? 'This client has no consultants on this product yet — add them, or default consultants, on the client screen.'
                      : 'No employee matches.'}
                  </div>
                )}
              </div>
            )}
          </div>
          {/* The task being placed, or a block picked for − / +: a narrow column
              beside the grid (client request), so the grid keeps its height. */}
          {pending && (
            <div className="flex w-64 shrink-0 flex-col gap-2.5 overflow-y-auto rounded-lg border-2 border-amber-400 bg-amber-50 p-3 text-sm dark:bg-amber-950/30" data-planner-panel="pending">
              <div>
                <div className="font-semibold">{pending.source === 'ticket' ? `New task on ${pendingNumber}` : draft?.label}</div>
                <div className="text-xs">for <b>{staffName(pending.row)}</b></div>
                <div className="mt-0.5 text-xs text-muted-foreground">{pendingWhen || 'Doesn’t fit — change its length'}</div>
              </div>
              {lengthControl(pending.minutes)}
              {pending.source === 'ticket' && (
                <>
                  {techOn && (
                    <div className="space-y-1">
                      <Label className="text-xs">Category {catChoices.length > 1 && <span className="text-red-600">*</span>}</Label>
                      {catChoices.length === 1
                        ? <div className="text-sm font-semibold">{catChoices[0].label} <span className="ml-1 rounded bg-violet-100 px-1.5 text-[10px] font-bold text-violet-700">Tech</span></div>
                        : catChoices.length === 0
                          ? <div className="text-xs text-red-600">This ticket has no technical assistance categories</div>
                          : (
                            <Combobox
                              value={form.techCategory}
                              options={catChoices}
                              onChange={(v) => setForm({ ...form, techCategory: v })}
                              placeholder="Pick the category"
                              maxRows={6}
                            />
                          )}
                    </div>
                  )}
                  {/* One field describes a task (client request) — no Title. */}
                  <div className="space-y-1">
                    <Label htmlFor="rp-desc" className="text-xs">Description <span className="text-red-600">*</span></Label>
                    <Textarea id="rp-desc" autoFocus rows={4} className="min-h-0 text-sm" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="What has to be done" />
                  </div>
                  {pendingTransports && (
                    <label className="flex items-center gap-2 text-xs">
                      <Checkbox checked={form.trRequired} onCheckedChange={(v) => setForm({ ...form, trRequired: v === true })} />
                      TR required
                    </label>
                  )}
                </>
              )}
              <div className="mt-auto flex gap-2">
                {pending.source === 'ticket' ? (
                  <Button size="sm" className="flex-1" onClick={createFromChip} disabled={saving || !form.description.trim() || !pendingWhen || (techOn && !pendingCategory)}>{saving ? 'Creating…' : 'Create task'}</Button>
                ) : (
                  <Button size="sm" className="flex-1" onClick={confirm} disabled={saving || !pendingWhen}>
                    {saving ? 'Saving…' : draft?.kind === 'new' ? 'Confirm & create' : 'Save slot'}
                  </Button>
                )}
                <Button size="sm" variant="ghost" onClick={() => (pending.source === 'ticket' || !draft ? setPending(null) : onOpenChange(false))}>Cancel</Button>
              </div>
            </div>
          )}
          {/* The Tickets list planner's open tickets (client request): filter by
              customer and module, then drag one onto a consultant's slot. */}
          {ticketPicker && !pending && !edit && (
            <div className="flex w-72 shrink-0 flex-col gap-2 overflow-hidden rounded-lg border bg-muted/20 p-3 text-sm" data-planner-panel="tickets">
              <Combobox
                value={cust}
                options={[{ value: '', label: 'All customers' }, ...customers]}
                onChange={(v) => { if (v === cust) return; setCust(v); setMod(''); setPage(0); }}
                placeholder="All customers"
                maxRows={7}
              />
              <Combobox
                value={mod}
                options={[{ value: '', label: 'All modules' }, ...modulesOf]}
                onChange={(v) => { if (v === mod) return; setMod(v); setPage(0); }}
                placeholder="All modules"
                maxRows={7}
              />
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input className="h-8 pl-8 text-sm" placeholder="Search tickets" value={tq} onChange={(e) => setTq(e.target.value)} />
              </div>
              <div className="text-xs text-muted-foreground">
                {openTickets.isLoading ? 'Loading…' : `${listed.length} open ticket${listed.length === 1 ? '' : 's'}`}
              </div>
              <div className="-mx-1 min-h-0 flex-1 space-y-1.5 overflow-y-auto px-1">
                {listed.map((t) => (
                  <div
                    key={t.id}
                    draggable={!pastDay}
                    data-planner-ticket={t.id}
                    onDragStart={(e) => onDragStart(e, { kind: 'listTicket', ticket: t })}
                    onDragEnd={() => { drag.current = null; setOver(null); }}
                    title={`${t.ticketNumber} — ${t.subject}\n${t.description}`}
                    className={`rounded-md border bg-background px-2.5 py-1.5 shadow-xs ${pastDay ? 'opacity-50' : 'cursor-grab hover:border-primary'}`}
                  >
                    <div className="flex items-center gap-1.5">
                      <GripVertical className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="text-xs font-semibold text-primary">{t.ticketNumber}</span>
                      {t.priority && <span className="ml-auto truncate text-[10px] text-muted-foreground">{t.priority}</span>}
                    </div>
                    <div className="truncate text-xs text-foreground">{t.subject}</div>
                    <div className="truncate text-[11px] text-muted-foreground">
                      {[t.customerName ?? 'Internal', t.moduleName ?? t.productName].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                ))}
                {!openTickets.isLoading && listed.length === 0 && (
                  <p className="px-1 py-4 text-center text-xs text-muted-foreground">No open tickets match.</p>
                )}
              </div>
            </div>
          )}
          {edit && !pending && (
            <div className="flex w-64 shrink-0 flex-col gap-2.5 overflow-y-auto rounded-lg border-2 border-primary/50 bg-primary/5 p-3 text-sm" data-planner-panel="edit">
              <div>
                <div className="font-semibold">{edit.block.ticketNumber} {edit.block.taskCode}</div>
                <div className="truncate text-xs" title={edit.block.title}>{edit.block.title}</div>
                <div className="mt-0.5 text-xs text-muted-foreground">{editWhen}</div>
              </div>
              {lengthControl(edit.minutes)}
              <div className="mt-auto flex gap-2">
                <Button size="sm" className="flex-1" onClick={saveEdit} disabled={saving || edit.minutes === edit.block.minutes}>{saving ? 'Saving…' : 'Save'}</Button>
                <Button size="sm" variant="ghost" onClick={() => setEdit(null)}>Cancel</Button>
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5"><i className="inline-block h-2.5 w-3.5 rounded-sm bg-primary" />This ticket</span>
          <span className="flex items-center gap-1.5"><i className="inline-block h-2.5 w-3.5 rounded-sm bg-sky-600" />Other tickets</span>
          <span className="flex items-center gap-1.5"><i className="inline-block h-2.5 w-3.5 rounded-sm bg-amber-400" />Being planned</span>
          <span className="flex items-center gap-1.5"><i className="inline-block h-2.5 w-3.5 rounded-sm bg-violet-600" />Technical task</span>
          <span className="flex items-center gap-1.5"><i className="inline-block h-2.5 w-3.5 rounded-sm bg-red-600" />Finished after its planned end</span>
          <span>Drag a block to move it (to another row to reassign it), drag its right edge to change its length, or click it for − / +.</span>
          {pages > 1 && (
            <span className="ml-auto flex items-center gap-1">
              <Button size="icon" variant="ghost" className="size-7" disabled={page === 0} onClick={() => setPage(page - 1)}><ChevronLeft className="size-4" /></Button>
              Page {page + 1} of {pages}
              <Button size="icon" variant="ghost" className="size-7" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}><ChevronRight className="size-4" /></Button>
            </span>
          )}
        </div>

        {/* Portalled: the dialog's transform would shift a fixed panel inside it, and its overflow clip it. */}
        {tip && !resize && createPortal(
          <div
            data-floating-panel
            className="pointer-events-none fixed z-[100] max-w-xs rounded-lg bg-slate-900 px-3 py-2 text-xs text-white shadow-xl"
            style={{ left: Math.min(tip.x + 14, window.innerWidth - 300), top: tip.y + 16 }}
          >
            <div className="text-sm font-semibold">{tip.item.label}{tip.item.block ? ` · ${tip.item.block.taskCode}` : ''}</div>
            <div className="mt-0.5">{tip.item.title}</div>
            {tip.item.description && <div className="mt-1.5 whitespace-pre-line opacity-85">{tip.item.description}</div>}
            <div className="mt-1.5 opacity-70">
              {tip.item.when} · {hoursText(tip.item.minutes)}
              {tip.item.agentNames.length > 0 && ` · agent ${tip.item.agentNames.join(', ')}`}
            </div>
            {!!tip.item.overrunMinutes && (
              <div className="mt-1 font-medium text-red-300">Finished {overrunText(tip.item.overrunMinutes)} after its planned end</div>
            )}
            {tip.item.block && !tip.item.canMove && !tip.item.canResize && tip.item.lockedReason && (
              <div className="mt-1 opacity-70">{tip.item.lockedReason}</div>
            )}
          </div>,
          document.body,
        )}
      </>
  );

  // The sidebar's Resource Planner screen (client request): the same planner,
  // in the content area under the tabs rather than over the whole app.
  // Its ✕ closes the screen (the page closes its tab).
  if (inline) {
    return (
      <div className="relative flex h-[calc(100svh-4.25rem)] min-h-[32rem] flex-col gap-3 rounded-lg border bg-background p-4">
        <button type="button" aria-label="Close" title="Close the Resource Planner" onClick={() => onOpenChange(false)}
          className="absolute top-3 right-3 rounded-sm p-1 text-muted-foreground opacity-70 hover:bg-accent hover:opacity-100">
          <X className="size-4" />
        </button>
        {body}
      </div>
    );
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { drag.current = null; setTip(null); } onOpenChange(o); }}>
      {/* Centred on the content area, beside the sidebar (client request) —
          --app-content-left is the sidebar's width, published by Layout. */}
      <DialogContent className={ticketPicker
        // From the Tickets list: the whole screen (client request).
        ? 'left-0 top-0 flex h-svh max-h-none w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-3 overflow-hidden rounded-none border-0 sm:max-w-none'
        : 'left-[calc(var(--app-content-left)+(100vw-var(--app-content-left))/2)] flex h-[calc(100svh-3rem)] w-[min(calc(100vw-var(--app-content-left)-3rem),max(64vw,52rem))] max-w-none flex-col gap-3 overflow-hidden sm:max-w-none'}>
        {body}
      </DialogContent>
    </Dialog>
  );
}

function PlannerRow({
  staff, cols, items, pinned, over, hoverKey, pickedKey, onDragOver, onDrop, onDragLeave, onDragStartItem, onDragEnd,
  onHover, onResizeStart, onPick, roster,
}: {
  staff: PlannerStaff;
  /** On the technical roster: "Basis · lead", "Web consultant" …, a lead starred. */
  roster?: TechRosterRow;
  cols: PlannerColumn[];
  items: Item[];
  pinned: boolean;
  over: { col: number; ok: boolean } | null;
  hoverKey: string | null;
  pickedKey: string | null;
  onDragOver: (e: DragEvent, row: string, col: number) => void;
  onDrop: (e: DragEvent, row: string, col: number) => void;
  onDragLeave: () => void;
  onDragStartItem: (e: DragEvent, it: Item) => void;
  onDragEnd: () => void;
  onHover: (t: Tip) => void;
  onResizeStart: (e: ReactPointerEvent, it: Item) => void;
  onPick: (it: Item) => void;
}) {
  const rowBg = pinned ? 'bg-amber-50 dark:bg-amber-950/20' : 'bg-background';
  const photo = assetUrl(staff.photoUrl);
  const cells: ReactNode[] = rowCells(cols, items).map((seg) => {
    const i = seg.col;
    const c = cols[i];
    if (seg.item) {
      const it = seg.item;
      const pending = it.key === PENDING;
      const lastPiece = seg.piece === it.pieces[it.pieces.length - 1];
      const firstPiece = seg.piece === it.pieces[0];
      const tone = pending ? 'bg-amber-400 text-amber-950 ring-2 ring-amber-600'
        : it.technical ? `bg-violet-600 text-white ${it.thisTicket ? 'ring-2 ring-primary' : ''}`
        : it.thisTicket ? 'bg-primary text-primary-foreground' : 'bg-sky-600 text-white';
      const linked = hoverKey === it.key || pickedKey === it.key ? 'ring-2 ring-offset-1 ring-slate-900 dark:ring-white' : '';
      return (
        <div key={i} className={`relative border-b border-r p-1 ${rowBg}`} style={{ gridColumn: `span ${seg.span}` }}
          onDragOver={(e) => onDragOver(e, staff.id, i)} onDrop={(e) => onDrop(e, staff.id, i)}>
          <div
            draggable={it.canMove}
            data-planner-block={it.key}
            onDragStart={(e) => onDragStartItem(e, it)}
            onDragEnd={onDragEnd}
            onClick={() => onPick(it)}
            onMouseMove={(e) => onHover({ x: e.clientX, y: e.clientY, item: it })}
            onMouseLeave={() => onHover(null)}
            className={`relative flex h-8 items-center gap-1 overflow-hidden rounded-md px-2 text-xs font-semibold ${tone} ${linked} ${FINISHED(it.status) ? 'opacity-70' : ''} ${it.overrunMinutes ? 'pr-3 ring-2 ring-red-500' : ''} ${it.canMove ? 'cursor-grab' : it.canResize ? 'cursor-pointer' : 'cursor-default'}`}
          >
            {firstPiece && it.continuesBefore && <ChevronLeft className="size-3 shrink-0 opacity-80" />}
            <span className="truncate">{it.label}</span>
            {lastPiece && it.continuesAfter && <ChevronRight className="ml-auto size-3 shrink-0 opacity-80" />}
            {/* Finished late: a red edge — the overrun itself is in the hover. */}
            {!!it.overrunMinutes && <span className="absolute inset-y-0 right-0 w-1.5 bg-red-600" />}
          </div>
          {/* The stretch handle — a sibling, so grabbing it never starts a move. */}
          {lastPiece && it.canResize && (
            <div
              data-planner-resize={it.key}
              title="Drag to change its length"
              onPointerDown={(e) => onResizeStart(e, it)}
              className="absolute inset-y-1 right-0.5 z-10 flex w-2.5 cursor-ew-resize items-center justify-center rounded-r-md hover:bg-black/20"
            >
              <span className="h-5 w-0.5 rounded bg-white/80" />
            </div>
          )}
        </div>
      );
    }
    const hl = over && over.col === i ? (over.ok ? 'bg-primary/15' : 'bg-red-100 dark:bg-red-950/40') : '';
    return c.kind === 'break'
      ? <div key={i} className="border-b border-r bg-[repeating-linear-gradient(45deg,var(--color-muted),var(--color-muted)_5px,transparent_5px,transparent_10px)]" />
      : <div key={i} data-planner-cell={`${staff.id}|${i}`} className={`h-[2.4rem] border-b border-r ${hl || rowBg}`}
        onDragOver={(e) => onDragOver(e, staff.id, i)} onDrop={(e) => onDrop(e, staff.id, i)} onDragLeave={onDragLeave} />;
  });
  return (
    <>
      <div className={`sticky left-0 z-10 flex items-center gap-2 border-b border-r px-2.5 py-1 ${rowBg}`}>
        {photo
          ? <img src={photo} alt="" className="size-6.5 shrink-0 rounded-full object-cover" />
          : <span className="flex size-6.5 shrink-0 items-center justify-center rounded-full bg-slate-500 text-[10px] font-semibold text-white">{staff.name.slice(0, 2).toUpperCase()}</span>}
        <div className="min-w-0">
          <div className="truncate text-[13px] font-medium leading-tight" title={staff.name}>
            {staff.name}{roster?.lead && <span className="ml-1 text-amber-500" title="Category lead">★</span>}
          </div>
          <div className="truncate text-[11px] leading-tight text-muted-foreground">
            {roster ? roster.label : [staff.employeeId, staff.department].filter(Boolean).join(' · ') || staff.username}
          </div>
        </div>
      </div>
      {cells}
    </>
  );
}

/** Each slot column's number ("Slot 1", "Slot 2" …), breaks skipped. */
function slotNumbers(cols: PlannerColumn[]): number[] {
  let n = 0;
  return cols.map((c) => (c.kind === 'slot' ? ++n : 0));
}

/** A row cut into cells: each piece of a task spans the slot columns it covers. */
function rowCells(cols: PlannerColumn[], items: Item[]): { col: number; span: number; item?: Item; piece?: PlannerPiece }[] {
  const out: { col: number; span: number; item?: Item; piece?: PlannerPiece }[] = [];
  let i = 0;
  while (i < cols.length) {
    const c = cols[i];
    let hit: { item: Item; piece: PlannerPiece } | undefined;
    if (c.kind === 'slot') {
      for (const it of items) {
        const piece = it.pieces.find((p) => p.from < c.to && p.to > c.from);
        if (piece) { hit = { item: it, piece }; break; }
      }
    }
    if (!hit) { out.push({ col: i, span: 1 }); i++; continue; }
    let span = 1;
    while (i + span < cols.length && cols[i + span].kind === 'slot' && hit.piece.to > cols[i + span].from) span++;
    out.push({ col: i, span, item: hit.item, piece: hit.piece });
    i += span;
  }
  return out;
}
