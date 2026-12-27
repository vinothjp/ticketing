import { distanceMeters, distanceText, nearest } from './geo';

describe('geo', () => {
  it('measures a known distance (Coimbatore to Tiruppur, about 45 km)', () => {
    const m = distanceMeters(11.0168, 76.9558, 11.1085, 77.3411);
    expect(m).toBeGreaterThan(42000);
    expect(m).toBeLessThan(45000);
  });
  it('is zero for the same point and small for 100 m north', () => {
    expect(distanceMeters(11, 77, 11, 77)).toBe(0);
    expect(Math.round(distanceMeters(11, 77, 11.0009, 77))).toBeGreaterThan(95);
    expect(Math.round(distanceMeters(11, 77, 11.0009, 77))).toBeLessThan(105);
  });
  it('picks the nearest point', () => {
    const hit = nearest(11, 77, [{ id: 'far', latitude: 12, longitude: 77 }, { id: 'near', latitude: 11.001, longitude: 77 }]);
    expect(hit?.point.id).toBe('near');
    expect(nearest(11, 77, [])).toBeNull();
  });
  it('words a distance', () => {
    expect(distanceText(850)).toBe('850 m');
    expect(distanceText(1400)).toBe('1.4 km');
  });
});
