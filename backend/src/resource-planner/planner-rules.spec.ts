import { buildColumns, layTask, segmentsOverlap, validateTemplate, zonedDayMinute, zonedInstant, DEFAULT_TEMPLATE } from './planner-rules';

describe('Resource planner rules', () => {
  it('cuts the default day into seven slots around lunch', () => {
    expect(buildColumns(DEFAULT_TEMPLATE).map((c) => c.label)).toEqual([
      '10:00–11:00', '11:00–12:00', '12:00–13:00', 'Lunch', '14:00–15:00', '15:00–16:00', '16:00–17:00', '17:00–18:00',
    ]);
  });

  it('shortens the slot before a break and restarts after it', () => {
    const cols = buildColumns({ dayStart: '09:30', dayEnd: '12:00', slotMinutes: 60, breaks: [{ name: 'Tea', from: '11:00', to: '11:15' }] });
    expect(cols.map((c) => c.label)).toEqual(['09:30–10:30', '10:30–11:00', 'Tea', '11:15–12:00']);
  });

  it('lays a task over whole slots, stepping over lunch and on into the next day', () => {
    // 2 h from 12:00: 12–13, lunch, 14–15.
    expect(layTask(DEFAULT_TEMPLATE, '2026-12-28', 720, 120)).toEqual({
      segments: [{ date: '2026-12-28', from: 720, to: 780 }, { date: '2026-12-28', from: 840, to: 900 }],
    });
    // 10 h from 10:00: the day's 7 working hours, then 3 more the next morning.
    expect(layTask(DEFAULT_TEMPLATE, '2026-12-31', 600, 600)).toEqual({
      segments: [
        { date: '2026-12-31', from: 600, to: 780 }, { date: '2026-12-31', from: 840, to: 1080 },
        { date: '2027-01-01', from: 600, to: 780 },
      ],
    });
    expect(layTask(DEFAULT_TEMPLATE, '2026-12-28', 630, 60)).toHaveProperty('error'); // not a slot start
    expect(layTask(DEFAULT_TEMPLATE, '2026-12-28', 600, 90)).toHaveProperty('error'); // not whole slots
  });

  it('spots two layouts sharing a minute', () => {
    const a = [{ date: '2026-12-28', from: 720, to: 780 }, { date: '2026-12-28', from: 840, to: 900 }];
    expect(segmentsOverlap(a, [{ date: '2026-12-28', from: 780, to: 840 }])).toBe(false); // lunch itself
    expect(segmentsOverlap(a, [{ date: '2026-12-28', from: 870, to: 960 }])).toBe(true);
    expect(segmentsOverlap(a, [{ date: '2026-12-29', from: 720, to: 780 }])).toBe(false);
  });

  it('refuses a break outside the day', () => {
    expect(() => validateTemplate({ dayStart: '10:00', dayEnd: '18:00', slotMinutes: 60, breaks: [{ name: 'Late', from: '18:30', to: '19:00' }] }))
      .toThrow('inside the working day');
  });

  it('converts a tenant wall-clock time to UTC and back', () => {
    const at = zonedInstant('2026-12-28', 600, 'Asia/Kolkata');
    expect(at.toISOString()).toBe('2026-12-28T04:30:00.000Z');
    expect(zonedDayMinute(at, 'Asia/Kolkata')).toEqual({ date: '2026-12-28', minute: 600 });
  });
});
