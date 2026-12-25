import { SheetColumn } from '../lib/spreadsheet';

/** One client location as the export writes it. */
export interface LocationSheetRow {
  companyCode?: string | null;
  clientName: string;
  name: string;
  address?: string | null;
  latitude: number;
  longitude: number;
  radiusMeters: number;
}

/** The radius a location gets when none is given. */
export const DEFAULT_LOCATION_RADIUS = 200;
export const MIN_LOCATION_RADIUS = 10;
export const MAX_LOCATION_RADIUS = 5000;

/**
 * The Client locations sheet — the import's template and the Clients export's
 * Locations sheet alike, so an export goes straight back as a no-op. Matched on
 * Company code + Location name; Client name is there to read only.
 */
export const LOCATION_COLUMNS: SheetColumn<LocationSheetRow>[] = [
  {
    header: 'Company code', aliases: ['client code'], width: 14,
    value: (r) => r.companyCode ?? '',
    note: 'Required. The client\'s Company code — the only way a row finds its client.',
  },
  {
    header: 'Client name', width: 40,
    value: (r) => r.clientName,
    note: 'For reading only — the import ignores it. The Company code decides the client.',
  },
  {
    header: 'Location name', aliases: ['location', 'branch', 'site'], width: 22,
    value: (r) => r.name,
    note: 'Required, e.g. Head office or Unit 2. A name the client already has updates that location; a new name adds one.',
  },
  {
    header: 'Address', width: 60,
    value: (r) => r.address ?? '',
    note: 'Optional. Blank keeps the current address.',
  },
  {
    header: 'Latitude', aliases: ['lat'], width: 12,
    value: (r) => r.latitude,
    note: 'Required for a new location. A number such as 11.0168, or as written by a map ("Latitude: 11.25° N"; S makes it negative). Google Maps\' "11.0168, 76.9558" pasted here fills Longitude too.',
  },
  {
    header: 'Longitude', aliases: ['lng', 'long'], width: 12,
    value: (r) => r.longitude,
    note: 'Required for a new location. A number such as 76.9558 (W makes it negative).',
  },
  {
    header: 'Radius (m)', aliases: ['radius', 'radius m', 'radius (meters)'], width: 12,
    value: (r) => r.radiusMeters,
    note: `How close, in metres, counts as being at the location: ${MIN_LOCATION_RADIUS} to ${MAX_LOCATION_RADIUS}. Blank gives a new location ${DEFAULT_LOCATION_RADIUS} m and keeps an existing one's.`,
  },
];

export const LOCATION_IMPORT_NOTES = [
  'One row per location. A client may have several; none is required.',
  'Company code finds the client — it must already exist. Location name is the key within that client (ignoring capitals): an existing name updates that location, a new one adds it.',
  'On an update, a blank cell leaves the stored value alone. Remove a location on the client\'s Edit page.',
  'Extra columns are ignored, so a working sheet with your own notes imports as it is.',
];

/**
 * Reads a coordinate as people write it: a number, or text such as
 * "Latitude: 11.25307178497° N" / "Longitude :  77.545052". S or W makes it
 * negative. Returns null for blank, NaN for something unreadable.
 */
export function parseCoordinate(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  const text = String(value).trim();
  if (!text) return null;
  const m = text.match(/-?\d+(?:\.\d+)?/);
  if (!m) return NaN;
  const n = Number(m[0]);
  // A hemisphere letter standing on its own (not inside "Latitude"/"Longitude").
  const letters = text.replace(/latitude|longitude|lat|lng|long/gi, ' ');
  return /(^|[^A-Za-z])[SW]([^A-Za-z]|$)/.test(letters) ? -Math.abs(n) : n;
}

/** "11.0168, 76.9558" — the pair Google Maps copies — split into its two halves. */
export function splitPair(value: unknown): [number, number] | null {
  if (typeof value !== 'string') return null;
  const parts = value.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length !== 2) return null;
  const [a, b] = parts.map(parseCoordinate);
  return a !== null && b !== null && Number.isFinite(a) && Number.isFinite(b) ? [a, b] : null;
}

/** The checks every location write shares; returns the message, or null when fine. */
export function locationProblem(lat: number, lng: number, radius: number): string | null {
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) return 'Latitude must be a number between -90 and 90';
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) return 'Longitude must be a number between -180 and 180';
  if (lat === 0 && lng === 0) return 'Latitude and longitude 0, 0 is not a real location';
  if (!Number.isInteger(radius) || radius < MIN_LOCATION_RADIUS || radius > MAX_LOCATION_RADIUS) {
    return `Radius must be a whole number of metres from ${MIN_LOCATION_RADIUS} to ${MAX_LOCATION_RADIUS}`;
  }
  return null;
}
