/** One row of the Edit Client page's Locations section, as typed (strings until saved). */
export type LocationRow = {
  /** Present once saved. */
  id?: string;
  /** A stable key for React while the row has no id. */
  key: string;
  name: string;
  address: string;
  latitude: string;
  longitude: string;
  radius: string;
};

/** A location as the API returns it. */
export type SavedLocation = {
  id: string;
  name: string;
  address: string | null;
  latitude: number;
  longitude: number;
  radiusMeters: number;
};

export const DEFAULT_RADIUS = 200;
const MIN_RADIUS = 10;
const MAX_RADIUS = 5000;

let seq = 0;
export const newLocationRow = (): LocationRow => ({
  key: `new-${++seq}`, name: '', address: '', latitude: '', longitude: '', radius: String(DEFAULT_RADIUS),
});

export const toRows = (saved: SavedLocation[]): LocationRow[] => saved.map((l) => ({
  id: l.id, key: l.id, name: l.name, address: l.address ?? '',
  latitude: String(l.latitude), longitude: String(l.longitude), radius: String(l.radiusMeters),
}));

/** "11.0168, 76.9558" — what Google Maps copies — as its two halves, else null. */
export function splitPair(text: string): [string, string] | null {
  const parts = text.split(',').map((p) => p.trim());
  if (parts.length !== 2 || parts.some((p) => !/^-?\d+(\.\d+)?$/.test(p))) return null;
  return [parts[0], parts[1]];
}

/** The first problem with the list, worded for a toast; null when it can be saved. */
export function locationsProblem(rows: LocationRow[]): string | null {
  const names = new Set<string>();
  for (const [i, r] of rows.entries()) {
    const label = r.name.trim() || `Location ${i + 1}`;
    if (!r.name.trim()) return `${label}: give it a name`;
    const key = r.name.trim().toLowerCase();
    if (names.has(key)) return `Two locations are called "${r.name.trim()}" — give each its own name`;
    names.add(key);
    const lat = Number(r.latitude);
    const lng = Number(r.longitude);
    if (r.latitude.trim() === '' || !Number.isFinite(lat) || lat < -90 || lat > 90) return `${label}: latitude must be a number between -90 and 90`;
    if (r.longitude.trim() === '' || !Number.isFinite(lng) || lng < -180 || lng > 180) return `${label}: longitude must be a number between -180 and 180`;
    if (lat === 0 && lng === 0) return `${label}: 0, 0 is not a real location`;
    const radius = Number(r.radius);
    if (!Number.isInteger(radius) || radius < MIN_RADIUS || radius > MAX_RADIUS) {
      return `${label}: radius must be a whole number of metres from ${MIN_RADIUS} to ${MAX_RADIUS}`;
    }
  }
  return null;
}

/** The body PUT :id/locations takes. */
export const toPayload = (rows: LocationRow[]) => rows.map((r) => ({
  ...(r.id ? { id: r.id } : {}),
  name: r.name.trim(),
  address: r.address.trim() || null,
  latitude: Number(r.latitude),
  longitude: Number(r.longitude),
  radiusMeters: Number(r.radius),
}));

/** Compared to decide whether the list needs saving at all. */
export const locationsKey = (rows: LocationRow[]) => JSON.stringify(toPayload(rows));

/**
 * Google Maps for picking or checking the spot: at the location's coordinates
 * when both are filled, else at its typed address, else the map itself.
 */
export function pickUrl(r: Pick<LocationRow, 'latitude' | 'longitude' | 'address'>): string {
  const lat = r.latitude.trim();
  const lng = r.longitude.trim();
  const query = lat && lng && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng)) ? `${lat},${lng}` : r.address.trim();
  return query
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`
    : 'https://www.google.com/maps';
}
