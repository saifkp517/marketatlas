import { createHash } from 'node:crypto';
import { DayValues, rowHash } from './daily';

const v: DayValues = {
  storylineId: 'l1',
  day: '2026-11-20',
  incidentIds: ['a'],
  newIncidentIds: ['a'],
  n7: 1,
  n14: 1,
  n30: 1,
  baselineWeekly: 0,
  trend: 'steady',
  ruleVersion: 1,
  modelVersions: ['m'],
  domainVersion: 1,
};

// the hash as it was computed before alert_ids existed
const oldHash = (x: DayValues) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        x.storylineId,
        x.day,
        x.incidentIds,
        x.newIncidentIds,
        x.n7,
        x.n14,
        x.n30,
        Number(x.baselineWeekly),
        x.trend,
        x.ruleVersion,
        x.modelVersions,
        x.domainVersion ?? null,
      ]),
    )
    .digest('hex');

describe('storyline_day rowHash', () => {
  it('is unchanged for rows without alerts, so rows saved before alert_ids still verify', () => {
    expect(rowHash(v)).toBe(oldHash(v));
    expect(rowHash({ ...v, alertIds: [] })).toBe(oldHash(v));
  });

  it('covers the alert ids when there are some, whatever their order', () => {
    expect(rowHash({ ...v, alertIds: ['x'] })).not.toBe(oldHash(v));
    expect(rowHash({ ...v, alertIds: ['y', 'x'] })).toBe(
      rowHash({ ...v, alertIds: ['x', 'y'] }),
    );
  });
});
