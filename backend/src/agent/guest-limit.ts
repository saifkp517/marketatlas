/** Daily message limits for people chatting without signing in. */
export const GUEST_CONFIG = {
  /** Messages per visitor (IP address) per UTC day. */
  perVisitorPerDay: 10,
  /** Messages from all guests together per UTC day. Holds even if addresses are faked. */
  allPerDay: 200,
};

export class GuestLimited extends Error {}
export class GuestBusy extends Error {
  constructor() {
    super('The previous message is still being answered.');
  }
}

/** Counts are kept in this process: a restart or deploy resets them. */
export class GuestLimit {
  private day = '';
  private total = 0;
  private readonly used = new Map<string, number>();
  private readonly busy = new Set<string>();

  constructor(
    private readonly o = GUEST_CONFIG,
    private readonly now = () => new Date(),
  ) {}

  /** Counts one message, before it costs anything. Call the returned function when it is done. */
  take(visitor: string): () => void {
    const day = this.now().toISOString().slice(0, 10);
    if (day !== this.day) {
      this.day = day;
      this.total = 0;
      this.used.clear();
    }
    const mine = this.used.get(visitor) ?? 0;
    if (mine >= this.o.perVisitorPerDay)
      throw new GuestLimited(
        `You've used today's ${this.o.perVisitorPerDay} free messages.`,
      );
    if (this.total >= this.o.allPerDay)
      throw new GuestLimited(
        'Chat without an account is full for today.',
      );
    if (this.busy.has(visitor)) throw new GuestBusy();
    this.used.set(visitor, mine + 1);
    this.total++;
    this.busy.add(visitor);
    return () => this.busy.delete(visitor);
  }
}
