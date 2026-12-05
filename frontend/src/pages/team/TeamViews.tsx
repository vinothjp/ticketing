import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronRight, ListChecks, Ticket as TicketIcon } from 'lucide-react';
import Gantt, { type GanttPopupContext, type GanttTask } from 'frappe-gantt';
import { taskStatusLabel } from '@/pages/tickets/detail/taskMeta';
import { WorkTabsContext } from '@/components/workTabsContext';
import { useDateFormat } from '@/lib/dateFormat';
import { cn } from '@/lib/utils';
import '../projects/detail/frappe-gantt.vendor.css';
import '../projects/detail/frappe-gantt.overrides.css';
import {
  HOURS_PER_DAY, addDays, dayStart, hrs, isWeekday, isoDay, loadTone, memberName, mondayOf, taskCode, windowLoad,
  type Member, type TeamData, type WorkItem,
} from './teamPlan';

/** Opens a ticket in its own tab, leaving this screen as it is. */
function useOpenTicket() {
  const { openTab } = useContext(WorkTabsContext);
  const navigate = useNavigate();
  return (ticketId: string, taskId?: string | null) => {
    const to = `/tickets/${ticketId}${taskId ? '?tab=tasks' : ''}`;
    if (openTab) openTab(to, { exact: true });
    else navigate(to);
  };
}

function PersonCell({ member }: { member: Member }) {
  return (
    <div className="min-w-0" style={{ paddingLeft: `${member.depth * 14}px` }}>
      <div className="truncate text-sm font-medium text-foreground" title={memberName(member)}>
        {memberName(member)}
        {member.depth === 0 && <span className="ml-1 text-xs font-normal text-muted-foreground">(you)</span>}
        {!member.isActive && <span className="ml-1 text-xs font-normal text-destructive">(inactive)</span>}
      </div>
      {member.designation && <div className="truncate text-xs text-muted-foreground">{member.designation}</div>}
    </div>
  );
}

const th = 'border-r bg-muted/50 px-3 py-2 text-left text-xs font-semibold text-muted-foreground last:border-r-0';
const td = 'border-r border-t px-3 py-2 align-middle last:border-r-0';

function Panel({ children }: { children: ReactNode }) {
  return <div className="overflow-x-auto rounded-lg border bg-card">{children}</div>;
}

// ---- Tickets, as the reporting tree -------------------------------------------

export function HierarchyView({ data }: { data: TeamData }) {
  const open = useOpenTicket();
  const { fmtDate } = useDateFormat();
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const toggle = (id: string) =>
    setClosed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const reportsOf = (id: string) => data.members.filter((m) => m.managerId === id);
  const ticketById = new Map(data.tickets.map((t) => [t.id, t]));
  const today = dayStart(new Date());

  const due = (value: string | null) =>
    value ? (
      <span className={cn('shrink-0 whitespace-nowrap text-xs', dayStart(value) < today ? 'font-semibold text-destructive' : 'text-muted-foreground')}>
        Due {fmtDate(value)}
      </span>
    ) : null;

  const node = (member: Member): ReactNode => {
    const tickets = data.tickets.filter((t) => t.assigneeId === member.id);
    const tasks = data.tasks.filter((t) => t.assigneeId === member.id);
    const shut = closed.has(member.id);
    return (
      <div key={member.id} className={member.depth ? 'ml-5 border-l pl-3' : undefined}>
        <button
          type="button"
          onClick={() => toggle(member.id)}
          aria-expanded={!shut}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent"
        >
          {shut ? <ChevronRight className="size-4 shrink-0" /> : <ChevronDown className="size-4 shrink-0" />}
          <span className="font-medium text-foreground">{memberName(member)}</span>
          {member.depth === 0 && <span className="text-xs text-muted-foreground">(you)</span>}
          {member.designation && <span className="truncate text-xs text-muted-foreground">{member.designation}</span>}
          <span className="ml-auto shrink-0 text-xs text-muted-foreground">
            {tickets.length} ticket{tickets.length === 1 ? '' : 's'} · {tasks.length} task{tasks.length === 1 ? '' : 's'}
          </span>
        </button>
        {!shut && (
          <div className="mb-1">
            {tickets.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => open(t.id)}
                className="ml-6 flex w-[calc(100%-1.5rem)] items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-accent"
              >
                <TicketIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="shrink-0 text-muted-foreground">{t.ticketNumber}</span>
                <span className="min-w-0 flex-1 truncate text-foreground" title={t.subject}>{t.subject}</span>
                {t.priority && <span className="shrink-0 text-xs text-muted-foreground">{t.priority}</span>}
                <span className="shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium">{t.status}</span>
                {due(t.dueDate)}
              </button>
            ))}
            {tasks.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => open(t.ticketId, t.id)}
                className="ml-6 flex w-[calc(100%-1.5rem)] items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-accent"
              >
                <ListChecks className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="shrink-0 text-muted-foreground">
                  {ticketById.get(t.ticketId)?.ticketNumber} {taskCode(t.taskNumber)}
                </span>
                <span className="min-w-0 flex-1 truncate text-foreground" title={t.title}>{t.title}</span>
                <span className="shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium">{taskStatusLabel(t.status)}</span>
                {due(t.dueDate)}
              </button>
            ))}
            {reportsOf(member.id).map(node)}
          </div>
        )}
      </div>
    );
  };

  return <div className="rounded-lg border bg-card p-2">{data.members.filter((m) => m.depth === 0).map(node)}</div>;
}

// ---- Resource plan: hours per person per week ---------------------------------

export function ResourcePlanView({ data, load }: { data: TeamData; load: Map<string, Map<string, number>> }) {
  const { fmtDate } = useDateFormat();
  const weeks = Array.from({ length: 8 }, (_, i) => addDays(mondayOf(new Date()), i * 7));
  return (
    <>
      <p className="mb-2 text-xs text-muted-foreground">
        Planned hours each week against the hours left in it ({HOURS_PER_DAY}h per weekday).
      </p>
      <Panel>
        <table className="w-full text-sm">
          <thead>
            <tr>
              <th className={cn(th, 'min-w-52')}>Person</th>
              {weeks.map((w) => <th key={isoDay(w)} className={cn(th, 'whitespace-nowrap text-center')}>{fmtDate(w)}</th>)}
            </tr>
          </thead>
          <tbody>
            {data.members.map((m) => (
              <tr key={m.id}>
                <td className={cn(td, 'max-w-64')}><PersonCell member={m} /></td>
                {weeks.map((w) => {
                  const { planned, capacity, pct } = windowLoad(load, m.id, w, addDays(w, 6));
                  return (
                    <td key={isoDay(w)} className={cn(td, 'text-center tabular-nums', loadTone(pct))} title={`${pct}% of ${capacity}h`}>
                      {planned ? `${hrs(planned)} / ${capacity}h` : '—'}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
    </>
  );
}

// ---- Capacity load ------------------------------------------------------------

export function CapacityView({
  data, items, load,
}: {
  data: TeamData;
  items: WorkItem[];
  load: Map<string, Map<string, number>>;
}) {
  const [weeks, setWeeks] = useState(2);
  const today = dayStart(new Date());
  // To the end of the n-th week, counting the current one.
  const end = addDays(mondayOf(today), weeks * 7 - 1);
  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>Window</span>
        {[1, 2, 4, 8].map((w) => (
          <button
            key={w}
            type="button"
            onClick={() => setWeeks(w)}
            className={cn('rounded-md border px-2 py-1', weeks === w ? 'bg-primary text-primary-foreground' : 'hover:bg-accent')}
          >
            {w === 1 ? 'This week' : `${w} weeks`}
          </button>
        ))}
        <span>Hours are what is left of each estimate, spread to its due date.</span>
      </div>
      <Panel>
        <table className="w-full text-sm">
          <thead>
            <tr>
              <th className={cn(th, 'min-w-52')}>Person</th>
              <th className={cn(th, 'w-1/3')}>Load</th>
              <th className={th}>Planned</th>
              <th className={th}>Free</th>
              <th className={th}>Open items</th>
              <th className={th}>Overdue</th>
              <th className={th} title="Items with no estimate carry no hours">No estimate</th>
              <th className={th} title="Estimated hours on items with no due date — not in the load">No due date</th>
            </tr>
          </thead>
          <tbody>
            {data.members.map((m) => {
              const mine = items.filter((i) => i.personId === m.id);
              const { planned, capacity, pct } = windowLoad(load, m.id, today, end);
              const undated = mine.filter((i) => !i.due).reduce((sum, i) => sum + (i.hours ?? 0), 0);
              const overdue = mine.filter((i) => i.overdue).length;
              return (
                <tr key={m.id}>
                  <td className={cn(td, 'max-w-64')}><PersonCell member={m} /></td>
                  <td className={td}>
                    <div className="flex items-center gap-2">
                      <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-muted">
                        <div
                          className={cn('h-full', pct > 100 ? 'bg-destructive' : pct > 80 ? 'bg-amber-500' : 'bg-emerald-500')}
                          style={{ width: `${Math.min(pct, 100)}%` }}
                        />
                      </div>
                      <span className={cn('w-14 rounded px-1 text-right text-xs font-semibold tabular-nums', loadTone(pct))}>{pct}%</span>
                    </div>
                  </td>
                  <td className={cn(td, 'tabular-nums whitespace-nowrap')}>{hrs(planned)} / {capacity}h</td>
                  <td className={cn(td, 'tabular-nums')}>{hrs(Math.max(0, capacity - planned))}</td>
                  <td className={cn(td, 'tabular-nums')}>{mine.length}</td>
                  <td className={cn(td, 'tabular-nums', overdue && 'font-semibold text-destructive')}>{overdue}</td>
                  <td className={cn(td, 'tabular-nums')}>{mine.filter((i) => i.hours == null).length}</td>
                  <td className={cn(td, 'tabular-nums')}>{undated ? hrs(undated) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Panel>
    </>
  );
}

// ---- Timeline: one row per person ---------------------------------------------

export function TimelineView({ data, items }: { data: TeamData; items: WorkItem[] }) {
  const open = useOpenTicket();
  const { fmtDate } = useDateFormat();
  const [offset, setOffset] = useState(0);
  const today = dayStart(new Date());
  const from = addDays(mondayOf(today), offset * 7);
  const DAYS = 35;
  const to = addDays(from, DAYS);
  const pos = (d: Date) => Math.min(100, Math.max(0, ((d.getTime() - from.getTime()) / (to.getTime() - from.getTime())) * 100));
  const weeks = Array.from({ length: DAYS / 7 }, (_, i) => addDays(from, i * 7));
  // An item with no due date runs on as far as today.
  const endOf = (i: WorkItem) => addDays(i.due ?? (today > i.start ? today : i.start), 1);

  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <button type="button" className="rounded-md border px-2 py-1 hover:bg-accent" onClick={() => setOffset((o) => o - 4)}>← Earlier</button>
        <button type="button" className="rounded-md border px-2 py-1 hover:bg-accent" onClick={() => setOffset(0)}>Today</button>
        <button type="button" className="rounded-md border px-2 py-1 hover:bg-accent" onClick={() => setOffset((o) => o + 4)}>Later →</button>
        <span>From the day raised to the due date. Red is overdue; dashed has no due date.</span>
      </div>
      <Panel>
        <div className="min-w-[720px]">
          <div className="flex border-b bg-muted/50 text-xs font-semibold text-muted-foreground">
            <div className="w-56 shrink-0 border-r px-3 py-2">Person</div>
            <div className="flex flex-1">
              {weeks.map((w) => <div key={isoDay(w)} className="flex-1 border-r px-2 py-2 last:border-r-0">{fmtDate(w)}</div>)}
            </div>
          </div>
          {data.members.map((m) => {
            const mine = items
              .filter((i) => i.personId === m.id && i.start < to && endOf(i) > from)
              .sort((a, b) => a.start.getTime() - b.start.getTime());
            return (
              <div key={m.id} className="flex border-b last:border-b-0">
                <div className="w-56 shrink-0 border-r px-3 py-2"><PersonCell member={m} /></div>
                <div className="relative flex-1 py-1" style={{ minHeight: 44 }}>
                  {offset <= 0 && offset > -5 && (
                    <div className="absolute inset-y-0 w-px bg-destructive/60" style={{ left: `${pos(today)}%` }} title="Today" />
                  )}
                  {mine.map((i) => (
                    <div key={i.key} className="relative h-6">
                      <button
                        type="button"
                        onClick={() => open(i.ticketId, i.taskId)}
                        title={`${i.label}\n${i.status} · ${fmtDate(i.start)} → ${i.due ? fmtDate(i.due) : 'no due date'}${i.hours != null ? ` · ${hrs(i.hours)} left` : ''}`}
                        className={cn(
                          'absolute top-0.5 h-5 min-w-3 truncate rounded px-1 text-left text-[11px] leading-5',
                          i.overdue ? 'bg-destructive/20 text-destructive' : i.taskId ? 'bg-violet-500/20 text-foreground' : 'bg-primary/20 text-foreground',
                          !i.due && 'border border-dashed border-muted-foreground bg-transparent',
                        )}
                        style={{ left: `${pos(i.start)}%`, width: `${Math.max(1.5, pos(endOf(i)) - pos(i.start))}%` }}
                      >
                        {i.label}
                      </button>
                    </div>
                  ))}
                  {!mine.length && <div className="px-3 py-1.5 text-xs text-muted-foreground">Nothing in this period</div>}
                </div>
              </div>
            );
          })}
        </div>
      </Panel>
    </>
  );
}

// ---- Gantt --------------------------------------------------------------------

/** Frappe builds its popup and labels from strings, so ticket text is escaped. */
const escapeHtml = (v: string) =>
  v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function TeamGanttView({ data, items }: { data: TeamData; items: WorkItem[] }) {
  const open = useOpenTicket();
  const { fmtDate } = useDateFormat();
  const containerRef = useRef<HTMLDivElement>(null);
  const today = dayStart(new Date());

  // A summary bar per person (in tree order), then their work under it.
  const bars = useMemo(() => {
    const out: (GanttTask & { _item?: WorkItem; _info: string })[] = [];
    for (const m of data.members) {
      const mine = items.filter((i) => i.personId === m.id).sort((a, b) => a.start.getTime() - b.start.getTime());
      if (!mine.length) continue;
      const end = (i: WorkItem) => (i.due && i.due >= i.start ? i.due : i.due ? i.start : today > i.start ? today : i.start);
      out.push({
        id: `person-${m.id}`,
        name: `${'  '.repeat(m.depth)}${memberName(m)}`,
        start: isoDay(new Date(Math.min(...mine.map((i) => i.start.getTime())))),
        end: isoDay(new Date(Math.max(...mine.map((i) => end(i).getTime())))),
        custom_class: 'gt-section',
        _info: `${mine.length} open item(s)`,
      });
      for (const i of mine) {
        out.push({
          id: i.key,
          name: `${'  '.repeat(m.depth + 2)}${i.label}`,
          start: isoDay(i.start),
          end: isoDay(end(i)),
          custom_class: i.overdue ? 'gt-overdue' : i.taskId ? 'gt-REVIEW' : 'gt-IN_PROGRESS',
          _item: i,
          _info: [i.status, i.due ? `Due ${fmtDate(i.due)}` : 'No due date', i.hours != null ? `${hrs(i.hours)} left` : 'No estimate'].join(' · '),
        });
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `today` and `fmtDate` don't change what is drawn
  }, [data.members, items]);

  const signature = JSON.stringify(bars.map((b) => [b.id, b.start, b.end, b.name]));
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    el.innerHTML = '';
    if (!bars.length) return;
    new Gantt(el, bars.map((b) => ({ ...b, name: b.name })), {
      view_mode: 'Week',
      view_mode_select: true,
      today_button: true,
      readonly: true,
      readonly_dates: true,
      readonly_progress: true,
      infinite_padding: false,
      popup_on: 'hover',
      // Three weeks back, so recently due and overdue work is in view beside today.
      scroll_to: isoDay(addDays(dayStart(new Date()), -21)),
      popup: (ctx: GanttPopupContext) => {
        const bar = ctx.task as GanttTask & { _info?: string };
        return `<div class="title">${escapeHtml(bar.name.trim())}</div><div class="details">${escapeHtml(bar._info ?? '')}</div>`;
      },
      on_click: (task: GanttTask) => {
        const item = bars.find((b) => b.id === task.id)?._item;
        if (item) open(item.ticketId, item.taskId);
      },
    });
    return () => { el.innerHTML = ''; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rebuilt only when the bars change
  }, [signature]);

  if (!bars.length) {
    return <div className="rounded-lg border border-dashed py-12 text-center text-sm text-muted-foreground">No open work to chart.</div>;
  }
  return (
    <div className="min-w-0">
      <p className="mb-2 text-xs text-muted-foreground">
        Blue is a ticket, amber a task, red overdue. Click a bar to open it; weekdays count {HOURS_PER_DAY}h.
        {!isWeekday(today) && ' Today is a weekend.'}
      </p>
      <div ref={containerRef} className="min-w-0 max-w-full" />
    </div>
  );
}
