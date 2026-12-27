import type { SheetColumn } from '../lib/spreadsheet';
import { formatTenantDate } from '../tickets/ticket-email';

/** One trip as the export writes it. */
export interface TravelSheetRow {
  employeeId?: string | null;
  employeeName?: string | null;
  travelDate: string;
  vehicle: string;
  destinationType: string;
  customerName?: string | null;
  startAt: Date;
  startOdometer: number;
  startLat: number;
  startLng: number;
  endAt?: Date | null;
  endOdometer?: number | null;
  endLat?: number | null;
  endLng?: number | null;
  distanceKm?: number | null;
  toll: boolean;
  tollAmount?: number | null;
}

type Org = { dateFormat?: string | null; timeFormat?: string | null; timeZone?: string | null } | null;

export const DESTINATION_LABELS: Record<string, string> = { CLIENT: 'Client', OFFICE: 'Office', HOME: 'Home' };
const coords = (lat?: number | null, lng?: number | null) => (lat != null && lng != null ? `${lat.toFixed(6)}, ${lng.toFixed(6)}` : '');

/** Export only — trips are made on the screen, never typed into a sheet. Times on the organization's clock. */
export const TRAVEL_COLUMNS = (org: Org): SheetColumn<TravelSheetRow>[] => {
  const time = (v?: Date | null) => (v ? formatTenantDate(v, org?.timeFormat || 'HH:mm', org?.timeZone) ?? '' : '');
  const day = (v: string) => formatTenantDate(new Date(`${v}T12:00:00Z`), org?.dateFormat, 'UTC') ?? v;
  return [
    { header: 'Employee ID', value: (r) => r.employeeId ?? '', width: 14 },
    { header: 'Employee name', value: (r) => r.employeeName ?? '', width: 24 },
    { header: 'Travel date', value: (r) => day(r.travelDate), width: 14 },
    { header: 'Travel by', value: (r) => r.vehicle, width: 10 },
    { header: 'To', value: (r) => DESTINATION_LABELS[r.destinationType] ?? r.destinationType, width: 10 },
    { header: 'Client name', value: (r) => r.customerName ?? '', width: 30 },
    { header: 'Start time', value: (r) => time(r.startAt), width: 10 },
    { header: 'Start odometer', value: (r) => r.startOdometer, width: 14 },
    { header: 'Start GPS', value: (r) => coords(r.startLat, r.startLng), width: 24 },
    { header: 'End time', value: (r) => time(r.endAt), width: 10 },
    { header: 'End odometer', value: (r) => r.endOdometer ?? '', width: 14 },
    { header: 'End GPS', value: (r) => coords(r.endLat, r.endLng), width: 24 },
    { header: 'Total km', value: (r) => r.distanceKm ?? '', width: 10 },
    { header: 'Toll', value: (r) => (r.endAt ? (r.toll ? 'Yes' : 'No') : ''), width: 8 },
    { header: 'Toll amount', value: (r) => (r.toll ? r.tollAmount ?? '' : ''), width: 12 },
  ];
};
