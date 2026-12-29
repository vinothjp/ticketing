import { SheetColumn, dateCell } from '../lib/spreadsheet';
import { DAY_PART_LABELS, KIND_LABELS, STATUS_LABELS } from './leave-meta';

/** One request as the export writes it (the service's list view). */
export interface LeaveSheetRow {
  requestNumber: string;
  employeeId?: string | null;
  employeeName?: string | null;
  kind: string;
  leaveType?: string | null;
  fromDate: string;
  toDate: string;
  dayPart: string;
  days: number;
  startTime?: string | null;
  endTime?: string | null;
  minutes: number;
  reason: string;
  status: string;
  decidedByName?: string | null;
  decidedAt?: Date | null;
  decisionNote?: string | null;
  createdAt: Date;
  /** LOP days of an approved leave, 1 for an LOP permission (leave/paid-leave.ts); null when not approved. */
  lop?: number | null;
}

const day = (v: string) => dateCell(`${v}T12:00:00Z`);
export const hoursText = (m: number) => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;

/**
 * Drives the export, the blank template and the header matching of the import.
 * An import is add-only: a row is always a new request (exportOnly columns are
 * read-back context).
 */
export const LEAVE_COLUMNS: SheetColumn<LeaveSheetRow>[] = [
  { header: 'Request no', value: (r) => r.requestNumber, width: 12, exportOnly: true },
  { header: 'Employee ID', aliases: ['employee', 'employee code', 'username'], value: (r) => r.employeeId ?? '', width: 14,
    note: 'Required. The employee\'s employee ID — or their username, full name or email — as on the Employee Master.' },
  { header: 'Employee name', value: (r) => r.employeeName ?? '', width: 24, exportOnly: true },
  { header: 'Type', aliases: ['kind', 'request type'], value: (r) => KIND_LABELS[r.kind] ?? r.kind, width: 12,
    note: 'Required. Leave or Permission.' },
  { header: 'Leave type', value: (r) => r.leaveType ?? '', width: 14,
    note: 'Leave only: Casual, Sick, Earned, Loss of pay or Other. Blank reads as Casual.' },
  { header: 'From date', aliases: ['date', 'start date'], value: (r) => day(r.fromDate), width: 12,
    note: 'Required. Any date — past dates are fine. For a permission this is its date.' },
  { header: 'To date', aliases: ['end date'], value: (r) => day(r.toDate), width: 12,
    note: 'Leave only. Blank means the same day as From date.' },
  { header: 'Day part', aliases: ['half day'], value: (r) => DAY_PART_LABELS[r.dayPart] ?? '', width: 12,
    note: 'Leave of one day only: Full day (default), First half or Second half.' },
  { header: 'Start time', value: (r) => r.startTime ?? '', width: 10, note: 'Permission only, e.g. 10:30.' },
  { header: 'End time', value: (r) => r.endTime ?? '', width: 10, note: 'Permission only, e.g. 12:00. After Start time.' },
  { header: 'Days', value: (r) => (r.kind === 'LEAVE' ? r.days : ''), width: 8, exportOnly: true },
  { header: 'Permission hours', value: (r) => (r.kind === 'PERMISSION' ? hoursText(r.minutes) : ''), width: 16, exportOnly: true },
  { header: 'LOP', value: (r) => (!r.lop ? '' : r.kind === 'LEAVE' ? `${r.lop} day${r.lop === 1 ? '' : 's'}` : 'Yes'), width: 10, exportOnly: true },
  { header: 'Reason', value: (r) => r.reason, width: 36, note: 'Required.' },
  { header: 'Status', value: (r) => STATUS_LABELS[r.status] ?? r.status, width: 12,
    note: 'Pending, Approved or Rejected. Blank means Approved — an import is for recording earlier records.' },
  { header: 'Decision note', value: (r) => r.decisionNote ?? '', width: 30, note: 'Optional. Kept with an Approved or Rejected record.' },
  { header: 'Decided by', value: (r) => r.decidedByName ?? '', width: 20, exportOnly: true },
  { header: 'Decided on', value: (r) => (r.decidedAt ? dateCell(r.decidedAt) : ''), width: 12, exportOnly: true },
  { header: 'Requested on', value: (r) => dateCell(r.createdAt), width: 12, exportOnly: true },
];
