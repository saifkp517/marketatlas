import { backfillDays, windowStamps } from './backfill';

describe('windowStamps', () => {
  it('ends at the launch (15-minute floor) unless incoming news is on', () => {
    const launched = new Date('2026-12-02T15:02:38Z');
    const now = new Date('2026-12-03T09:10:00Z');
    const s = windowStamps(launched, 1, now, false);
    expect(s).toHaveLength(96);
    expect(s[0]).toBe('20261202150000');
    expect(s[95]).toBe('20261201151500');
    expect(windowStamps(launched, 1, now, true)[0]).toBe('20261203090000');
  });
});

describe('backfillDays', () => {
  // 1 day of files ending 18:00 on the 2nd: 18:00..00:15 on the 2nd, 18:15..24:00 on the 1st
  const stamps = windowStamps(
    new Date('2026-12-02T18:00:00Z'),
    1,
    new Date('2026-12-02T18:00:00Z'),
    false,
  );
  const day = (d: string) => stamps.filter((s) => s.startsWith(d));

  it('groups the window by UTC day and marks the cut-off days partial', () => {
    const days = backfillDays(stamps, new Set());
    expect(days.map((d) => [d.day, d.files, d.partial])).toEqual([
      ['2026-12-01', 23, true],
      ['2026-12-02', 73, true],
    ]);
  });

  it('shows the newest unfinished day as active and older ones as pending', () => {
    const done = new Set(day('20261202').slice(0, 10));
    expect(backfillDays(stamps, done).map((d) => d.state)).toEqual([
      'pending',
      'active',
    ]);
  });

  it('is done when every file is, and moves the active cell back a day', () => {
    const newest = new Set(day('20261202'));
    expect(backfillDays(stamps, newest).map((d) => d.state)).toEqual([
      'active',
      'done',
    ]);
    expect(backfillDays(stamps, new Set(stamps)).map((d) => d.state)).toEqual([
      'done',
      'done',
    ]);
  });
});
