/** Distance in metres between two points on the Earth (haversine). */
export function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** "850 m" / "1.4 km" — a distance as a person reads it. */
export const distanceText = (m: number) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`);

/** The nearest of a set of located points, with its distance; null for none. */
export function nearest<T extends { latitude: number; longitude: number }>(lat: number, lng: number, points: T[]) {
  let best: { point: T; meters: number } | null = null;
  for (const p of points) {
    const meters = distanceMeters(lat, lng, p.latitude, p.longitude);
    if (!best || meters < best.meters) best = { point: p, meters };
  }
  return best;
}
