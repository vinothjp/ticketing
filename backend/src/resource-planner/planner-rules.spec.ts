import { buildColumns, fitTask, validateTemplate, zonedDayMinute, zonedInstant, DEFAULT_TEMPLATE } from './planner-rules';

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

  it('fits a task through consecutive slots and refuses a break or the day end', () => {
    expect(fitTask(DEFAULT_TEMPLATE, 600, 120)).toEqual({ end: 720 });
    expect(fitTask(DEFAULT_TEMPLATE, 720, 120)).toHaveProperty('error');
    expect(fitTask(DEFAULT_TEMPLATE, 1020, 120)).toHaveProperty('error');
    expect(fitTask(DEFAULT_TEMPLATE, 630, 60)).toHaveProperty('error');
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
