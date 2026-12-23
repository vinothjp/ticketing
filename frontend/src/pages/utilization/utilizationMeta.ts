/** Resource Utilization — shared constants and shapes. Mirrors `backend/src/utilization`. */
export const TICKET_COLOR = '#2563eb';
/** Which work the report counts (client request): tickets (default), change requests, or both. */
export type UtilKind = 'ticket' | 'cr' | 'all';
export const UTIL_KINDS: { value: UtilKind; label: string }[] = [
  { value: 'ticket', label: 'Tickets' }, { value: 'cr', label: 'Change requests' }, { value: 'all', label: 'All' },
];
export const CR_COLOR = '#7c3aed';

export interface UtilRow {
  userId: string; name: string; employeeId: string | null; department: string; managerId: string | null; managerName: string;
  ticketHours: number; crHours: number; booked: number; available: number; leaveDays: number; utilization: number;
  tickets: number; crTasks: number; teamPeople: number; teamBooked: number; teamAvailable: number; teamUtilization: number | null;
  group: string;
  groupKey: string;
}
export interface UtilGroup { label: string; key: string; people: number; ticketHours: number; crHours: number; booked: number; available: number; utilization: number }
export interface UtilReport {
  from: string; to: string; countedTo: string; kind: UtilKind; hoursPerDay: number; workingDays: number; isAdmin: boolean; groupBy: string;
  summary: { people: number; ticketHours: number; crHours: number; booked: number; available: number; utilization: number; tickets: number };
  groups: UtilGroup[];
  trend: { label: string; ticket: number; cr: number }[];
  trendUnit: 'day' | 'month';
  chartPeople: { name: string; ticketHours: number; crHours: number; available: number; utilization: number }[];
  departments: string[];
  managers: { id: string; name: string }[];
  items: UtilRow[]; total: number; page: number; pageSize: number; pages: number;
}

/** Utilization bands: what the colour of a figure says. Under 50% idle, up to 90% healthy, to 110% full, beyond it overloaded. */
export const BANDS = [
  { max: 50, label: 'Under-utilized', bar: 'bg-amber-400', text: 'text-amber-700', pill: 'bg-amber-100 text-amber-800' },
  { max: 90, label: 'Healthy', bar: 'bg-emerald-500', text: 'text-emerald-700', pill: 'bg-emerald-100 text-emerald-800' },
  { max: 110, label: 'Fully utilized', bar: 'bg-sky-500', text: 'text-sky-700', pill: 'bg-sky-100 text-sky-800' },
  { max: Infinity, label: 'Over-utilized', bar: 'bg-red-500', text: 'text-red-700', pill: 'bg-red-100 text-red-800' },
] as const;
export const bandOf = (pct: number) => BANDS.find((b) => pct < b.max) ?? BANDS[BANDS.length - 1];

export const h1 = (n: number) => `${Math.round(n * 10) / 10}`;
/** No working hours in the period (a Sunday, a full-leave day): a percentage means nothing, so say what happened. Null when there were hours to work. */
export const offDayText = (booked: number, available: number) =>
  available > 0 ? null : booked > 0 ? `Day off · ${h1(booked)} h` : '—';
export const pad = (n: number) => String(n).padStart(2, '0');
export const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const monthRange = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return { from: `${m}-01`, to: `${m}-${pad(new Date(y, mo, 0).getDate())}` };
};
