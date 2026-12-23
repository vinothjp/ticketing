/** Resource Utilization — shared constants and shapes. Mirrors `backend/src/utilization`. */

/** Which work the report counts (client request): tickets (default), change requests, or both. */
export type UtilKind = 'ticket' | 'cr' | 'all';
export const UTIL_KINDS: { value: UtilKind; label: string }[] = [
  { value: 'ticket', label: 'Tickets' }, { value: 'cr', label: 'Change requests' }, { value: 'all', label: 'All' },
];

export interface UtilRow {
  userId: string; name: string; employeeId: string | null; department: string; managerId: string | null; managerName: string;
  /** Tickets assigned to them and open in the period, and how many sit in each current status (by label). */
  tickets: number; ticketCounts: Record<string, number>;
  /** CRs they are an agent of, the same way. */
  crs: number; crCounts: Record<string, number>;
}
export interface UtilReport {
  from: string; to: string; kind: UtilKind; isAdmin: boolean;
  /** The status columns, in the Option List's order (empty for the kind not picked). */
  ticketStatuses: string[]; crStatuses: string[];
  departments: string[];
  managers: { id: string; name: string }[];
  items: UtilRow[]; total: number; page: number; pageSize: number; pages: number;
}

/** A status's colour dot — done green, rejected red, reopened orange, waiting amber, being worked blue. */
export function statusDot(status: string) {
  const s = status.trim().toLowerCase();
  if (/resolved|closed|completed|deployed/.test(s)) return 'bg-emerald-500';
  if (/rejected|cancel/.test(s)) return 'bg-red-500';
  if (/reopen/.test(s)) return 'bg-orange-500';
  if (/duplicate/.test(s)) return 'bg-slate-400';
  if (/hold|await|pending|review|info|authoris/.test(s)) return 'bg-amber-500';
  return 'bg-blue-500';
}

export const pad = (n: number) => String(n).padStart(2, '0');
export const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const monthRange = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return { from: `${m}-01`, to: `${m}-${pad(new Date(y, mo, 0).getDate())}` };
};
