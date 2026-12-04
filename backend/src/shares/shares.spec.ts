import { access, clampEvidence, newToken } from './shares';

describe('share access', () => {
  const live = { revokedAt: null };
  it('opens a public link for anyone', () => {
    expect(
      access(
        { ...live, visibility: 'public' },
        { signedIn: false, member: false },
      ),
    ).toBe('ok');
  });
  it('asks a signed-out viewer of a private link to sign in', () => {
    expect(
      access(
        { ...live, visibility: 'private' },
        { signedIn: false, member: false },
      ),
    ).toBe('sign-in');
  });
  it('blocks a signed-in non-member from a private link', () => {
    expect(
      access(
        { ...live, visibility: 'private' },
        { signedIn: true, member: false },
      ),
    ).toBe('forbidden');
  });
  it('opens a private link for a workspace member', () => {
    expect(
      access(
        { ...live, visibility: 'private' },
        { signedIn: true, member: true },
      ),
    ).toBe('ok');
  });
  it('closes a revoked link for everyone, public or not', () => {
    const revoked = { revokedAt: '2026-12-01T00:00:00Z' };
    expect(
      access(
        { ...revoked, visibility: 'public' },
        { signedIn: true, member: true },
      ),
    ).toBe('revoked');
  });
  it('makes unguessable URL-safe tokens', () => {
    const t = newToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(newToken()).not.toBe(t);
  });
});

describe('share evidence', () => {
  const T = Date.parse('2026-11-20T00:00:00Z');
  const H = 3_600_000;
  it('cuts an observatory share at its moment and its window', () => {
    const s = {
      targetType: 'observatory' as const,
      targetId: null,
      params: { at: new Date(T).toISOString() },
    };
    expect(
      clampEvidence(
        s,
        { from: T - 10 * H, to: T + 10 * H },
        { from: T - 5 * H },
      ),
    ).toEqual({ from: T - 5 * H, to: T });
    expect(clampEvidence(s, { from: T + H, to: T + 2 * H })).toBeNull();
  });
  it('serves a story share for that story only, up to its moment', () => {
    const s = {
      targetType: 'story' as const,
      targetId: 'a',
      params: { asOf: new Date(T).toISOString() },
    };
    expect(clampEvidence(s, { story: 'b', from: T - H, to: T })).toBeNull();
    expect(clampEvidence(s, { from: T - H, to: T })).toBeNull();
    expect(clampEvidence(s, { story: 'a', from: T - H, to: T + H })).toEqual({
      from: T - H,
      to: T,
    });
  });
  it('serves no evidence for chat or report shares', () => {
    expect(
      clampEvidence(
        { targetType: 'chat', targetId: 'x', params: {} },
        { from: 0, to: 1 },
      ),
    ).toBeNull();
  });
});
