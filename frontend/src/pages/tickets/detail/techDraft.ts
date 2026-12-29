import api from '../../../lib/api';
import type { TechAssistanceData, TechEntry, TechPerson } from './TechAssistancePanel';

/**
 * A task typed in the Technical assistance dialog, raised on Save & close. It
 * has no assignee field: it goes to the category's lead, who hands it on.
 */
export interface NewTechTask {
  title: string;
  description: string;
  estimate: string;
  dueDate: string;
  /** SAP S/4HANA: the task needs Transport Requests (TR Review). */
  trRequired?: boolean;
}

/**
 * What the Technical assistance dialog holds until **Save & close**: ticking a
 * category opens its Add task, and that task (with the category, when it is
 * not on the ticket yet) is what gets saved. A key is present only once the
 * agent touches that category.
 */
export interface TechDraft {
  /** Explicit untick of a category already on the ticket (withdraw). */
  want: Record<string, boolean>;
  tasks: Record<string, NewTechTask>;
}
export const EMPTY_TECH: TechDraft = { want: {}, tasks: {} };

export interface TechRow {
  category: string;
  label: string;
  team: TechPerson[];
  entry: TechEntry | undefined;
  /**
   * Ticked: the category has live work on the ticket (Open, not withdrawn) or a
   * task is staged for it. A completed category is unticked — ticking it again
   * raises a new task (client request).
   */
  want: boolean;
  /** The category's lead: the one on the ticket, else its starred head. */
  lead: TechPerson | undefined;
  task: NewTechTask | undefined;
}

/** One row per category: the product's, then any on the ticket it no longer lists. */
export function techRows(data: TechAssistanceData, d: TechDraft): TechRow[] {
  const byCat = new Map(data.entries.map((e) => [e.category, e]));
  const listed = new Set(data.categories.map((c) => c.value));
  const base = [
    ...data.categories.map((c) => ({ category: c.value, label: c.label, team: c.team })),
    ...data.entries.filter((e) => !listed.has(e.category))
      .map((e) => ({ category: e.category, label: e.label, team: [] as TechPerson[] })),
  ];
  return base.map((r) => {
    const entry = byCat.get(r.category);
    const task = d.tasks[r.category];
    const open = entry?.status === 'OPEN';
    return {
      ...r,
      entry,
      task,
      want: open ? d.want[r.category] ?? true : !!task,
      // On the ticket: its own lead, named like everyone else (name · username)
      // when they are in the category's list, else by the name the entry carries.
      // A completed category starts again under whoever is the head now.
      lead: open && entry
        ? r.team.find((p) => p.id === entry.consultantUserId)
          ?? { id: entry.consultantUserId, username: entry.consultantName ?? '', name: null }
        : r.team[0],
    };
  });
}

export interface TechChanges {
  request: { category: string; label: string; task: NewTechTask }[];
  withdraw: { id: string; label: string }[];
  tasks: { entryId: string; label: string; task: NewTechTask }[];
}

export function techChanges(data: TechAssistanceData | undefined, d: TechDraft): TechChanges {
  const out: TechChanges = { request: [], withdraw: [], tasks: [] };
  if (!data) return out;
  for (const r of techRows(data, d)) {
    const e = r.entry;
    if (!e) {
      if (r.task && r.lead) out.request.push({ category: r.category, label: r.label, task: r.task });
      continue;
    }
    if (r.task) { out.tasks.push({ entryId: e.id, label: r.label, task: r.task }); continue; }
    if (e.status === 'OPEN' && !r.want) out.withdraw.push({ id: e.id, label: r.label });
  }
  return out;
}

export const techChangeCount = (c: TechChanges) =>
  c.request.length + c.withdraw.length + c.tasks.length;

const postTask = (ticketId: string, techAssistanceId: string, t: NewTechTask) =>
  api.post(`/api/tickets/${ticketId}/tasks`, {
    // One field describes a task (client request): the server derives its title from it.
    description: t.description.trim(),
    estimatedHours: t.estimate.trim() ? Number(t.estimate) : undefined,
    dueDate: t.dueDate || undefined,
    techAssistanceId,
    trRequired: t.trRequired || undefined,
  });

/**
 * Serially, so a refusal stops the rest and the refetch shows what landed. A
 * new category is requested first and its task raised under the id it gets.
 */
export async function saveTechChanges(ticketId: string, c: TechChanges) {
  const base = `/api/tickets/${ticketId}/tech-assistance`;
  for (const w of c.withdraw) await api.delete(`${base}/${w.id}`);
  for (const t of c.tasks) await postTask(ticketId, t.entryId, t.task);
  for (const r of c.request) {
    // The server gives the category to its lead and the task follows it there.
    const { data: entry } = await api.post(base, { category: r.category });
    await postTask(ticketId, entry.id, r.task);
  }
}

/** The organization's switch is on, or the ticket already has categories. */
export const techShown = (data: TechAssistanceData) => data.enabled || data.entries.length > 0;
