import type { SheetColumn } from '../lib/spreadsheet';
import { formatTenantDate } from '../tickets/ticket-email';
import { DAY_STATUS_LABELS, type DayStatus } from './attendance-rules';

/** One attendance day as the Team view's export writes it. */
export interface AttendanceSheetRow {
  employeeId?: string | null;
  employeeName?: string | null;
  attendanceDate: string;
  locationType: string;
  customerName?: string | null;
  customerLocationName?: string | null;
  checkInDistanceM?: number | null;
  checkOutDistanceM?: number | null;
  checkOutCustomerName?: string | null;
  checkOutLocationName?: string | null;
  exceptionReason?: string | null;
  exceptionDecisionNote?: string | null;
  checkInAt: Date;
  checkInLat: number;
  checkInLng: number;
  checkOutAt?: Date | null;
  checkOutLat?: number | null;
  checkOutLng?: number | null;
  durationMinutes?: number | null;
  status: string;
  /** HR's rules: Present / Absent / Half-day leave / Leave / Not checked out. */
  dayStatus: DayStatus;
  missedReason?: string | null;
  missedDecisionNote?: string | null;
}

const LOCATION_LABELS: Record<string, string> = { OFFICE: 'Office', CUSTOMER_VISIT: 'Customer visit', MARKETING: 'Marketing' };

type Org = { dateFormat?: string | null; timeFormat?: string | null; timeZone?: string | null } | null;

const coords = (lat?: number | null, lng?: number | null) => (lat != null && lng != null ? `${lat.toFixed(6)}, ${lng.toFixed(6)}` : '');
/** "8h 05m" — the worked time as the screens show it. */
export const durationText = (m?: number | null) => (m == null ? '' : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`);

/**
 * Export only — attendance is made by checking in, never typed. Times are
 * written as text on the organization's own clock and formats, since the
 * server runs on UTC.
 */
export const ATTENDANCE_COLUMNS = (org: Org): SheetColumn<AttendanceSheetRow>[] => {
  const time = (v?: Date | null) => (v ? formatTenantDate(v, org?.timeFormat || 'HH:mm', org?.timeZone) ?? '' : '');
  const day = (v: string) => formatTenantDate(new Date(`${v}T12:00:00Z`), org?.dateFormat, 'UTC') ?? v;
  return [
    { header: 'Employee ID', value: (r) => r.employeeId ?? '', width: 14 },
    { header: 'Employee name', value: (r) => r.employeeName ?? '', width: 24 },
    { header: 'Attendance date', value: (r) => day(r.attendanceDate), width: 14 },
    { header: 'Location', value: (r) => LOCATION_LABELS[r.locationType] ?? r.locationType, width: 14 },
    { header: 'Customer', value: (r) => r.customerName ?? '', width: 24 },
    { header: 'Customer location', value: (r) => r.customerLocationName ?? '', width: 20 },
    { header: 'Check-in distance (m)', value: (r) => r.checkInDistanceM ?? '', width: 12 },
    { header: 'Check-in time', value: (r) => time(r.checkInAt), width: 12 },
    { header: 'Check-in GPS', value: (r) => coords(r.checkInLat, r.checkInLng), width: 24 },
    { header: 'Check-out time', value: (r) => time(r.checkOutAt), width: 12 },
    { header: 'Check-out GPS', value: (r) => coords(r.checkOutLat, r.checkOutLng), width: 24 },
    { header: 'Check-out customer', value: (r) => r.checkOutCustomerName ?? '', width: 24 },
    { header: 'Check-out location', value: (r) => r.checkOutLocationName ?? '', width: 20 },
    { header: 'Check-out distance (m)', value: (r) => r.checkOutDistanceM ?? '', width: 12 },
    { header: 'Total duration', value: (r) => durationText(r.durationMinutes), width: 12 },
    { header: 'Attendance', value: (r) => DAY_STATUS_LABELS[r.dayStatus] ?? '', width: 16 },
    { header: 'Status', value: (r) => r.status, width: 30 },
    { header: 'Missed check-out reason', value: (r) => r.missedReason ?? '', width: 30 },
    { header: 'Admin note', value: (r) => r.missedDecisionNote ?? '', width: 24 },
    { header: 'Location exception reason', value: (r) => r.exceptionReason ?? '', width: 30 },
    { header: 'Exception note', value: (r) => r.exceptionDecisionNote ?? '', width: 24 },
  ];
};
