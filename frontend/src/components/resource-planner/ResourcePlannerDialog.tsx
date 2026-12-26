import { useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CalendarDays, ChevronLeft, ChevronRight, GripVertical, Search } from 'lucide-react';
import api from '@/lib/api';
import { assetUrl } from '@/lib/assetUrl';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Combobox } from '@/components/ui/combobox';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  fitTask, hhmm, overrunText, shiftDay, type PlannerBlock, type PlannerBoard, type PlannerColumn, type PlannerStaff,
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
  /** Whole hours — the block's length. */
  hours: number;
  assigneeUserId: string;
  assigneeName: string;
  /** "New task" / "DEMO-T44 T-002". */
  label: string;
}

const PAGE = 20;
const FINISHED = (s: string) => s !== 'OPEN' && s !== 'IN_PROGRESS';
type Drag = { kind: 'draft' } | { kind: 'block'; block: PlannerBlock };
type Tip = { x: number; y: number; block?: PlannerBlock; draft?: boolean } | null;

/**
 * The Resource planner (client request): every active staff member as a row,
 * the Organization template's slots as columns, each planned ticket task as a
 * block showing its ticket number (cut short, full text and the task's
 * description on hover). With a `draft`, the task is dragged onto its
 * assignee's free slots and confirmed; a block already there is dragged along
 * its row to free a slot (a bump — Admins and the ticket's agent; the moved
 * task's agent and assignee are belled).
 */
export default function ResourcePlannerDialog({
  open, onOpenChange, ticketId, draft, onConfirm, onChanged, initialDate, initialAt,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The ticket it was opened from — its agent may move anyone's block. */
  ticketId?: string;
  draft?: PlannerDraft | null;
  /** New task: called with the slot once it is placed and confirmed (it creates the task). */
  onConfirm?: (slot: { date: string; startMinute: number }) => Promise<unknown>;
  /** After a block was moved or a re-plan was saved. */
  onChanged?: () => void;
  initialDate?: string;
  /** Open on the day of this instant (a task's planned start) — the server knows the tenant's time zone. */
  initialAt?: string | null;
}) {
  const qc = useQueryClient();
  const [date, setDate] = useState<string | undefined>(initialDate);
  const [dept, setDept] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const [placed, setPlaced] = useState<{ date: string; startMinute: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [over, setOver] = useState<{ row: string; col: number; ok: boolean } | null>(null);
  const [tip, setTip] = useState<Tip>(null);
  const drag = useRef<Drag | null>(null);

  // Each opening starts afresh: the draft unplaced, on the day asked for.
  useEffect(() => {
    if (!open) return;
    setPlaced(null); setDate(initialDate); setPage(0); setQ(''); setDept(''); setOver(null);
  }, [open, initialDate, draft?.taskId, draft?.kind]);

  const board = useQuery<PlannerBoard>({
    queryKey: ['resource-planner', date ?? initialAt ?? 'today', ticketId ?? ''],
    queryFn: async () => (await api.get('/api/resource-planner', { params: { date, ticketId, at: date ? undefined : initialAt ?? undefined } })).data,
    enabled: open,
  });
  const data = board.data;
  const day = data?.date ?? date ?? '';
  const pastDay = !!data && data.date < data.today;
  const cols: PlannerColumn[] = data?.columns ?? [];
  const minutes = draft ? draft.hours * 60 : 0;

  // The blocks on screen: a re-planned task's own block gives way to its draft.
  const blocks = useMemo(
    () => (data?.blocks ?? []).filter((b) => !(draft?.kind === 'replan' && b.taskId === draft.taskId)),
    [data, draft],
  );
  const draftBlock = useMemo<PlannerBlock | null>(() => (draft && placed && placed.date === day ? {
    taskId: '__draft__', ticketId: ticketId ?? '', ticketNumber: draft.label, taskCode: '', title: draft.title,
    description: draft.description, status: 'OPEN', assigneeUserId: draft.assigneeUserId,
    start: '', end: '', startMinute: placed.startMinute, endMinute: placed.startMinute + minutes,
    agentNames: [], thisTicket: true, canMove: true,
  } : null), [draft, placed, day, ticketId, minutes]);

  const byRow = useMemo(() => {
    const m = new Map<string, PlannerBlock[]>();
    for (const b of [...blocks, ...(draftBlock ? [draftBlock] : [])]) {
      if (!b.assigneeUserId) continue;
      m.set(b.assigneeUserId, [...(m.get(b.assigneeUserId) ?? []), b]);
    }
    return m;
  }, [blocks, draftBlock]);

  const departments = useMemo(
    () => [...new Set((data?.staff ?? []).map((s) => s.department?.trim()).filter(Boolean) as string[])].sort(),
    [data],
  );
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = (data?.staff ?? []).filter((s) =>
      (!dept || (s.department ?? '').trim() === dept)
      && (!needle || `${s.name} ${s.username} ${s.employeeId ?? ''}`.toLowerCase().includes(needle)));
    // The assignee being planned for leads the list.
    if (draft) {
      const i = list.findIndex((s) => s.id === draft.assigneeUserId);
      if (i > 0) list.unshift(...list.splice(i, 1));
    }
    return list;
  }, [data, dept, q, draft]);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const shown = rows.slice(page * PAGE, page * PAGE + PAGE);
  useEffect(() => { if (page >= pages) setPage(0); }, [page, pages]);

  /** Why the dragged thing can't go to (row, col) — or '' when it can. */
  const refusal = (row: string, colIndex: number, d: Drag | null): string => {
    if (!d || !data) return 'Nothing is being dragged';
    if (pastDay) return 'This day has passed — pick today or a later day';
    const col = cols[colIndex];
    if (!col || col.kind !== 'slot') return 'Drop it on a slot';
    const len = d.kind === 'draft' ? minutes : d.block.endMinute - d.block.startMinute;
    const owner = d.kind === 'draft' ? draft!.assigneeUserId : d.block.assigneeUserId;
    if (row !== owner) {
      return d.kind === 'draft'
        ? `Plan it on ${draft!.assigneeName}'s row — they are the assignee`
        : 'A block moves along its own row — change the assignee on the task to give it to someone else';
    }
    const fit = fitTask(cols, data.template.dayEnd, col.from, len);
    if ('error' in fit) return fit.error;
    const skip = d.kind === 'block' ? d.block.taskId : '__draft__';
    const clash = (byRow.get(row) ?? []).find((b) => b.taskId !== skip && b.status !== 'CANCELLED'
      && b.startMinute < fit.end && b.endMinute > col.from);
    if (clash) return `${hhmm(col.from)}–${hhmm(fit.end)} is taken by ${clash.ticketNumber} ${clash.taskCode} — drag that block to another slot first`;
    return '';
  };

  const onDragStart = (e: DragEvent, d: Drag) => {
    drag.current = d;
    setTip(null);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', d.kind === 'draft' ? 'draft' : d.block.taskId);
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
    if (d!.kind === 'draft') {
      setPlaced({ date: day, startMinute: col.from });
      return;
    }
    // A bump: moving a block already on the board saves at once.
    try {
      await api.patch(`/api/resource-planner/tasks/${d!.block.taskId}`, { date: day, startMinute: col.from, ticketId });
      toast.success(`${d!.block.ticketNumber} ${d!.block.taskCode} moved to ${hhmm(col.from)}`
        + (d!.block.thisTicket ? '' : ' — its agent has been notified'));
      qc.invalidateQueries({ queryKey: ['resource-planner'] });
      qc.invalidateQueries({ queryKey: ['ticket-tasks'] });
      qc.invalidateQueries({ queryKey: ['ticket-task'] });
      onChanged?.();
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Could not move the block');
      qc.invalidateQueries({ queryKey: ['resource-planner'] });
    }
  };

  const confirm = async () => {
    if (!draft || !placed) return;
    setSaving(true);
    try {
      if (draft.kind === 'new') {
        await onConfirm?.(placed);
      } else {
        await api.patch(`/api/resource-planner/tasks/${draft.taskId}`, { ...placed, ticketId });
        toast.success(`${draft.label} planned for ${placed.date.split('-').reverse().join('/')} ${hhmm(placed.startMinute)}–${hhmm(placed.startMinute + minutes)}`);
        onChanged?.();
      }
      qc.invalidateQueries({ queryKey: ['resource-planner'] });
      onOpenChange(false);
    } catch (err: any) {
      toast.error(err.response?.data?.message || 'Could not save the slot');
      qc.invalidateQueries({ queryKey: ['resource-planner'] });
    } finally {
      setSaving(false);
    }
  };

  const gridCols = `15rem ${cols.map((c) => (c.kind === 'break' ? '3.25rem' : 'minmax(5.5rem,1fr)')).join(' ')}`;
  const slotNos = slotNumbers(cols);

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { drag.current = null; setTip(null); } onOpenChange(o); }}>
      <DialogContent className="flex h-[calc(100svh-2rem)] flex-col overflow-hidden sm:max-w-[min(96vw,90rem)]">
        <DialogHeader>
          <DialogTitle>Resource planner</DialogTitle>
        </DialogHeader>

        {draft && (
          <div className="flex flex-wrap items-center gap-3 rounded-lg border-2 border-dashed border-amber-400 bg-amber-50 px-3 py-2 dark:bg-amber-950/30">
            <div
              draggable={!placed || placed.date !== day}
              onDragStart={(e) => onDragStart(e, { kind: 'draft' })}
              onDragEnd={() => { drag.current = null; setOver(null); }}
              className={`flex h-9 w-56 items-center gap-1.5 rounded-md bg-amber-400 px-2 text-xs font-semibold text-amber-950 shadow-sm ${placed && placed.date === day ? 'opacity-40' : 'cursor-grab'}`}
              title={draft.title}
            >
              <GripVertical className="size-3.5 shrink-0" />
              <span className="truncate">{draft.label} · {draft.title} · {draft.hours}h</span>
            </div>
            <p className="min-w-0 flex-1 text-xs text-amber-950 dark:text-amber-200">
              {placed
                ? <>Placed on <b>{placed.date.split('-').reverse().join('/')} {hhmm(placed.startMinute)}–{hhmm(placed.startMinute + minutes)}</b>. Drag the amber block to change it, then confirm.</>
                : <>Drag the block onto <b>{draft.assigneeName}</b>&apos;s free slots ({draft.hours} hour{draft.hours === 1 ? '' : 's'}, inside one working day).
                  {draft.kind === 'new' && <> The task is created only when you confirm.</>}
                  {data?.canBump && <> A slot is taken? Drag that block to another free slot first.</>}</>}
            </p>
            <Button size="sm" onClick={confirm} disabled={!placed || saving}>
              {saving ? 'Saving…' : draft.kind === 'new' ? 'Confirm & create task' : 'Save slot'}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          </div>
        )}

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
          <div className="relative w-full max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input className="pl-8" placeholder="Search employee" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} />
          </div>
          <div className="w-52">
            <Combobox
              value={dept}
              options={[{ value: '', label: 'All departments' }, ...departments.map((d) => ({ value: d, label: d }))]}
              onChange={(v) => { setDept(v); setPage(0); }}
              placeholder="All departments"
              maxRows={6}
            />
          </div>
          <span className="ml-auto text-xs text-muted-foreground">
            {pastDay ? 'A past day — read only' : `${rows.length} employee${rows.length === 1 ? '' : 's'}`}
          </span>
        </div>

        <div className="min-h-0 flex-1 overflow-auto rounded-lg border">
          {board.isLoading || !data ? (
            <p className="p-6 text-sm text-muted-foreground">Loading…</p>
          ) : (
            <div className="grid min-w-max text-sm" style={{ gridTemplateColumns: gridCols }}>
              <div className="sticky left-0 top-0 z-30 flex items-center border-b border-r bg-muted px-3 py-2 text-xs font-medium text-muted-foreground">Employee</div>
              {cols.map((c, i) => (
                <div key={i} className={`sticky top-0 z-20 border-b border-r px-2 py-1.5 text-xs ${c.kind === 'break' ? 'bg-muted text-center text-muted-foreground' : 'bg-muted'}`}>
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
                  blocks={byRow.get(s.id) ?? []}
                  pinned={!!draft && s.id === draft.assigneeUserId}
                  over={over?.row === s.id ? over : null}
                  onDragOver={onDragOver}
                  onDrop={onDrop}
                  onDragLeave={() => setOver(null)}
                  onDragStartBlock={(e, b) => (b.taskId === '__draft__' ? onDragStart(e, { kind: 'draft' }) : onDragStart(e, { kind: 'block', block: b }))}
                  onDragEnd={() => { drag.current = null; setOver(null); }}
                  onHover={setTip}
                  pastDay={pastDay}
                />
              ))}
              {shown.length === 0 && (
                <div className="col-span-full p-6 text-sm text-muted-foreground">No employee matches.</div>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5"><i className="inline-block h-2.5 w-3.5 rounded-sm bg-primary" />This ticket</span>
          <span className="flex items-center gap-1.5"><i className="inline-block h-2.5 w-3.5 rounded-sm bg-sky-600" />Other tickets</span>
          {draft && <span className="flex items-center gap-1.5"><i className="inline-block h-2.5 w-3.5 rounded-sm bg-amber-400" />Being planned</span>}
          <span className="flex items-center gap-1.5"><i className="inline-block h-2.5 w-3.5 rounded-sm bg-red-600" />Finished after its planned end</span>
          <span>Hover a block for its ticket and task.</span>
          {pages > 1 && (
            <span className="ml-auto flex items-center gap-1">
              <Button size="icon" variant="ghost" className="size-7" disabled={page === 0} onClick={() => setPage(page - 1)}><ChevronLeft className="size-4" /></Button>
              Page {page + 1} of {pages}
              <Button size="icon" variant="ghost" className="size-7" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}><ChevronRight className="size-4" /></Button>
            </span>
          )}
        </div>

        {/* Portalled: the dialog's transform would shift a fixed panel inside it, and its overflow clip it. */}
        {tip?.block && createPortal(
          <div
            data-floating-panel
            className="pointer-events-none fixed z-[100] max-w-xs rounded-lg bg-slate-900 px-3 py-2 text-xs text-white shadow-xl"
            style={{ left: Math.min(tip.x + 14, window.innerWidth - 300), top: tip.y + 16 }}
          >
            <div className="text-sm font-semibold">{tip.block.ticketNumber}{tip.block.taskCode ? ` · ${tip.block.taskCode}` : ''}</div>
            <div className="mt-0.5">{tip.block.title}</div>
            {tip.block.description && <div className="mt-1.5 whitespace-pre-line opacity-85">{tip.block.description}</div>}
            <div className="mt-1.5 opacity-70">
              {hhmm(tip.block.startMinute)}–{hhmm(tip.block.endMinute)}
              {tip.block.agentNames.length > 0 && ` · agent ${tip.block.agentNames.join(', ')}`}
            </div>
            {!!tip.block.overrunMinutes && (
              <div className="mt-1 font-medium text-red-300">Finished {overrunText(tip.block.overrunMinutes)} after its planned end</div>
            )}
          </div>,
          document.body,
        )}
      </DialogContent>
    </Dialog>
  );
}

function PlannerRow({
  staff, cols, blocks, pinned, over, onDragOver, onDrop, onDragLeave, onDragStartBlock, onDragEnd, onHover, pastDay,
}: {
  staff: PlannerStaff;
  cols: PlannerColumn[];
  blocks: PlannerBlock[];
  pinned: boolean;
  over: { col: number; ok: boolean } | null;
  onDragOver: (e: DragEvent, row: string, col: number) => void;
  onDrop: (e: DragEvent, row: string, col: number) => void;
  onDragLeave: () => void;
  onDragStartBlock: (e: DragEvent, b: PlannerBlock) => void;
  onDragEnd: () => void;
  onHover: (t: Tip) => void;
  pastDay: boolean;
}) {
  const rowBg = pinned ? 'bg-amber-50 dark:bg-amber-950/20' : 'bg-background';
  const photo = assetUrl(staff.photoUrl);
  const cells: ReactNode[] = segments(cols, blocks).map((seg) => {
    const i = seg.col;
    const c = cols[i];
    if (seg.block) {
      const b = seg.block;
      const draft = b.taskId === '__draft__';
      const tone = draft ? 'bg-amber-400 text-amber-950 ring-2 ring-amber-600'
        : b.thisTicket ? 'bg-primary text-primary-foreground' : 'bg-sky-600 text-white';
      const movable = !pastDay && (draft || b.canMove);
      return (
        <div key={i} className={`border-b border-r p-1 ${rowBg}`} style={{ gridColumn: `span ${seg.span}` }}
          onDragOver={(e) => onDragOver(e, staff.id, i)} onDrop={(e) => onDrop(e, staff.id, i)}>
          <div
            draggable={movable}
            onDragStart={(e) => onDragStartBlock(e, b)}
            onDragEnd={onDragEnd}
            onMouseMove={(e) => onHover({ x: e.clientX, y: e.clientY, block: b })}
            onMouseLeave={() => onHover(null)}
            className={`relative flex h-10 items-center overflow-hidden rounded-md px-2 text-xs font-semibold ${tone} ${FINISHED(b.status) ? 'opacity-70' : ''} ${b.overrunMinutes ? 'pr-3 ring-2 ring-red-500' : ''} ${movable ? 'cursor-grab' : 'cursor-default'}`}
          >
            <span className="truncate">{b.ticketNumber}</span>
            {/* Finished late: a red edge — the overrun itself is in the hover. */}
            {!!b.overrunMinutes && <span className="absolute inset-y-0 right-0 w-1.5 bg-red-600" />}
          </div>
        </div>
      );
    }
    const hl = over && over.col === i ? (over.ok ? 'bg-primary/15' : 'bg-red-100 dark:bg-red-950/40') : '';
    return c.kind === 'break'
      ? <div key={i} className="border-b border-r bg-[repeating-linear-gradient(45deg,var(--color-muted),var(--color-muted)_5px,transparent_5px,transparent_10px)]" />
      : <div key={i} className={`h-12 border-b border-r ${hl || rowBg}`}
        onDragOver={(e) => onDragOver(e, staff.id, i)} onDrop={(e) => onDrop(e, staff.id, i)} onDragLeave={onDragLeave} />;
  });
  return (
    <>
      <div className={`sticky left-0 z-10 flex items-center gap-2 border-b border-r px-3 py-1.5 ${rowBg}`}>
        {photo
          ? <img src={photo} alt="" className="size-8 shrink-0 rounded-full object-cover" />
          : <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-slate-500 text-[11px] font-semibold text-white">{staff.name.slice(0, 2).toUpperCase()}</span>}
        <div className="min-w-0">
          <div className="truncate font-medium" title={staff.name}>{staff.name}</div>
          <div className="truncate text-xs text-muted-foreground">{[staff.employeeId, staff.department].filter(Boolean).join(' · ') || staff.username}</div>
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

/** A row cut into cells: a block spans every column it covers, from the first slot it covers. */
function segments(cols: PlannerColumn[], blocks: PlannerBlock[]): { col: number; span: number; block?: PlannerBlock }[] {
  const out: { col: number; span: number; block?: PlannerBlock }[] = [];
  let i = 0;
  while (i < cols.length) {
    const c = cols[i];
    const b = c.kind === 'slot' ? blocks.find((x) => x.startMinute < c.to && x.endMinute > c.from) : undefined;
    if (!b) { out.push({ col: i, span: 1 }); i++; continue; }
    let span = 1;
    while (i + span < cols.length && b.endMinute > cols[i + span].from) span++;
    out.push({ col: i, span, block: b });
    i += span;
  }
  return out;
}
