/** One attendance day as the API returns it. */
export interface AttendanceRow {
  id: string;
  userId: string;
  attendanceDate: string;
  locationType: LocationType;
  customerName?: string | null;
  /** The client location the check-in matched (the nearest one when outside). */
  customerLocationName?: string | null;
  checkInDistanceM?: number | null;
  checkOutDistanceM?: number | null;
  /** Where a customer-visit check-out matched — any client's location (client request). */
  checkOutCustomerName?: string | null;
  checkOutLocationName?: string | null;
  /** Checked in outside the customer's locations: the reason and the Admin's decision. */
  exceptionReason?: string | null;
  exceptionStatus?: 'PENDING' | 'APPROVED' | 'REJECTED' | null;
  exceptionDecisionNote?: string | null;
  checkInAt: string;
  checkInPhoto: string;
  checkInLat: number;
  checkInLng: number;
  checkInAccuracy?: number | null;
  checkOutAt?: string | null;
  checkOutPhoto?: string | null;
  checkOutLat?: number | null;
  checkOutLng?: number | null;
  /** Withheld (null) on the employee's own rows — client request. */
  durationMinutes?: number | null;
  /** The day's hours as a colour band — sent on the employee's own rows too. */
  durationBand?: DurationBand | null;
  missedReason?: string | null;
  missedLeftAt?: string | null;
  missedStatus?: 'PENDING' | 'APPROVED' | 'REJECTED' | null;
  missedDecisionNote?: string | null;
  status: string;
  employeeName?: string | null;
  employeeId?: string | null;
}

export interface MyAttendance {
  employee: { id: string; name: string; employeeId?: string | null };
  /** Marketing staff: attendance is written by their trips — no check-in here. */
  fromTrips?: boolean;
  today: string;
  record: AttendanceRow | null;
  missed: AttendanceRow[];
}

export type LocationType = 'OFFICE' | 'CUSTOMER_VISIT' | 'MARKETING';
export const LOCATION_LABEL: Record<string, string> = { OFFICE: 'Office', CUSTOMER_VISIT: 'Customer visit', MARKETING: 'Marketing' };

/** "850 m" / "1.4 km". */
export const distanceText = (m?: number | null) => (m == null ? '' : m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`);

/** "8h 05m". */
export const durationText = (m?: number | null) => (m == null ? '—' : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`);

/**
 * Hours worked, in four colour bands (client request) — mirrors `durationBand`
 * in `attendance.service.ts`: under 2h red, 2–4h yellow, 4–6h light green,
 * 6h and over green.
 */
export type DurationBand = 'RED' | 'YELLOW' | 'LIGHT_GREEN' | 'GREEN';
export const DURATION_BANDS: { key: DurationBand; label: string; cls: string }[] = [
  { key: 'RED', label: 'Under 2h', cls: 'bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300' },
  { key: 'YELLOW', label: '2h – 4h', cls: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-950/40 dark:text-yellow-300' },
  { key: 'LIGHT_GREEN', label: '4h – 6h', cls: 'bg-lime-100 text-lime-800 dark:bg-lime-950/40 dark:text-lime-300' },
  { key: 'GREEN', label: '6h and over', cls: 'bg-emerald-200 text-emerald-900 dark:bg-emerald-900/50 dark:text-emerald-200' },
];
export const durationBandMeta = (band?: string | null) => DURATION_BANDS.find((b) => b.key === band) ?? null;

/** A day key ("YYYY-MM-DD") as a local date, for the tenant's date format. */
export const dayDate = (key: string) => new Date(`${key}T00:00:00`);

export const mapUrl = (lat?: number | null, lng?: number | null) =>
  lat != null && lng != null ? `https://www.google.com/maps?q=${lat},${lng}` : null;

export const coordsText = (lat?: number | null, lng?: number | null) =>
  lat != null && lng != null ? `${lat.toFixed(6)}, ${lng.toFixed(6)}` : '—';

/** The day's status as a coloured pill. */
export function statusTone(status: string) {
  if (status.startsWith('Checked out')) return 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300';
  if (status === 'Checked in') return 'bg-sky-100 text-sky-800 dark:bg-sky-950/40 dark:text-sky-300';
  if (status.includes('awaiting')) return 'bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300';
  return 'bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300';
}

export type Position = { latitude: number; longitude: number; accuracy: number };

/**
 * The device's position, fresh. A refusal says how to fix it — check-in is
 * blocked without a location (client request).
 */
export function readPosition(): Promise<Position> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      reject(new Error('This device cannot share its location.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ latitude: p.coords.latitude, longitude: p.coords.longitude, accuracy: p.coords.accuracy }),
      (e) => reject(new Error(e.code === e.PERMISSION_DENIED
        ? 'Location access is blocked. Allow location for this site in your browser settings, then try again.'
        : e.code === e.TIMEOUT
          ? 'Your location took too long to find. Move to an open spot and try again.'
          : 'Your location could not be found. Turn on location (GPS) and try again.')),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    );
  });
}
