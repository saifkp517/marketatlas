import { planAssignments } from './assign';
import { evaluate } from './escalation';
import { parseOutput } from '../labels/types';

const P = {
  minIncidents7d: 3,
  ratio: 2,
  baselineWeeks: 4,
  minBaselineWeekly: 0.5,
};
const d = (h: number) => new Date(Date.UTC(2026, 10, 1, h));
const st = (
  id: string,
  h: number,
  ents: string[],
  line: string | null = null,
  blocked = false,
) => ({
  id,
  firstSeen: d(h),
  title: id,
  entities: ents,
  storylineId: line,
  blocked,
});

describe('escalation v1', () => {
  it('needs 3 incidents', () => expect(evaluate(2, 0, P)).toBe('steady'));
  it('near-zero baseline is new', () =>
    expect(evaluate(3, 0.25, P)).toBe('new'));
  it('2x baseline escalates', () =>
    expect(evaluate(4, 2, P)).toBe('escalating'));
  it('under 2x is steady', () => expect(evaluate(3, 2, P)).toBe('steady'));
});

describe('planAssignments', () => {
  it('two linked unassigned stories start one storyline', () => {
    const p = planAssignments(
      [st('a', 0, ['x', 'y']), st('b', 1, ['x', 'y', 'z'])],
      [],
      2,
    );
    expect(p.creates).toHaveLength(1);
    expect(p.joins.map((j) => j.storylineId)).toEqual(['new:0', 'new:0']);
  });
  it('a lone story stays alone; one shared entity is not a link', () => {
    const p = planAssignments(
      [st('a', 0, ['x', 'y']), st('b', 1, ['x', 'q'])],
      [],
      2,
    );
    expect(p.joins).toEqual([]);
  });
  it('a bridge story merges the newer storyline into the older', () => {
    const p = planAssignments(
      [
        st('a', 0, ['x', 'y'], 'L1'),
        st('b', 1, ['p', 'q'], 'L2'),
        st('c', 2, ['x', 'y', 'p', 'q']),
      ],
      [
        { id: 'L2', createdAt: d(5) },
        { id: 'L1', createdAt: d(1) },
      ],
      2,
    );
    expect(p.merges).toEqual([{ from: 'L2', into: 'L1' }]);
    expect(p.joins).toEqual([{ storyId: 'c', storylineId: 'L1' }]);
  });
  it('shared rare names are not enough when the stories are about different things', () => {
    const u = (x: number) => [x, Math.sqrt(1 - x * x)];
    const a = { ...st('a', 0, ['x', 'y']), centroid: [1, 0] };
    const near = { ...st('b', 1, ['x', 'y']), centroid: u(0.8) };
    const far = { ...st('c', 2, ['x', 'y']), centroid: u(-0.2) }; // 0.43 to b, -0.2 to a
    const p = planAssignments([a, near, far], [], 2, 0.55);
    expect(p.joins.map((j) => j.storyId).sort()).toEqual(['a', 'b']);
  });
  it('blocked stories are never placed', () => {
    const p = planAssignments(
      [st('a', 0, ['x', 'y'], 'L1'), st('b', 1, ['x', 'y'], null, true)],
      [{ id: 'L1', createdAt: d(0) }],
      2,
    );
    expect(p.joins).toEqual([]);
  });
});

describe('parseOutput', () => {
  it('accepts fenced JSON and normalises reason', () =>
    expect(
      parseOutput(
        '```json\n{"label":"Incident","reason":"physical attack","confidence":0.9}\n```',
      ),
    ).toEqual({
      label: 'incident',
      reason: 'physical_attack',
      confidence: 0.9,
    }));
  it('rejects reasons outside the list', () =>
    expect(() =>
      parseOutput({ label: 'incident', reason: 'vibes', confidence: 1 }),
    ).toThrow());
});
