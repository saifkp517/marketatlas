/**
 * The citation registry shared by the researcher and the conversational agent. Before a tool
 * result reaches the model, code numbers every headline ([n], by URL), hides URLs and opaque
 * ids, and gives stories and storylines letter names (story-A, line-B: no digits, so the number
 * check cannot trip on an id). It also collects the numbers and dates the results state, which
 * are the only ones an answer may use (see pipeline/agent/validate.ts).
 */

export interface ResearchSource {
  n: number;
  url: string;
  title: string;
  outlet: string | null;
  /** YYYY-MM-DD of the headline (its timestamp, or the day its story first appeared). */
  date: string;
  ts: string | null;
  /** The story the headline is in, as the model saw it (story-A) and as stored. */
  story: string | null;
  /** Empty when the headline has no story. */
  storyId: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}):\d{2}(?:\.\d+)?Z$/;
const ALIAS_RE = /^(story|line)-[A-Z]{1,3}$/;
const DROP = new Set(['url', 'gkgRecordId', 'copyOf']);
const DATE_KEYS = ['ts', 'firstSeen', 'firstSliceTs', 'sliceTs'];

const letters = (i: number) => {
  let s = '';
  for (let n = i; ; n = Math.floor(n / 26) - 1) {
    s = String.fromCharCode(65 + (n % 26)) + s;
    if (n < 26) break;
  }
  return s;
};

export class Registry {
  readonly sources: ResearchSource[] = [];
  private byUrl = new Map<string, ResearchSource>();
  private rank = new Map<string, number>();
  readonly story = new Map<string, string>(); // uuid -> story-A
  readonly line = new Map<string, string>(); // uuid -> line-A
  private back = new Map<string, string>(); // alias -> uuid
  /** Numbers (counts, rates) and dates the results state; the answer may use them. */
  readonly numbers = new Set<string>();
  readonly dates = new Set<string>();
  /** Sources actually shown to the model (a cut result hides the tail). */
  readonly shown = new Set<number>();

  /** Everything needed to rebuild the registry (stored with a chat session). */
  snapshot(): RegistrySnapshot {
    return {
      sources: this.sources.map((s) => ({ ...s })),
      rank: Object.fromEntries(this.rank),
      story: Object.fromEntries(this.story),
      line: Object.fromEntries(this.line),
      numbers: [...this.numbers],
      dates: [...this.dates],
      shown: [...this.shown],
    };
  }

  static restore(s: Partial<RegistrySnapshot> | null | undefined): Registry {
    const r = new Registry();
    if (!s) return r;
    for (const src of s.sources ?? []) {
      r.sources.push({ ...src });
      r.byUrl.set(src.url, r.sources[r.sources.length - 1]);
    }
    for (const [url, k] of Object.entries(s.rank ?? {})) r.rank.set(url, k);
    for (const [id, a] of Object.entries(s.story ?? {})) {
      r.story.set(id, a);
      r.back.set(a, id);
    }
    for (const [id, a] of Object.entries(s.line ?? {})) {
      r.line.set(id, a);
      r.back.set(a, id);
    }
    for (const x of s.numbers ?? []) r.numbers.add(x);
    for (const x of s.dates ?? []) r.dates.add(x);
    for (const x of s.shown ?? []) r.shown.add(x);
    return r;
  }

  private alias(kind: 'story' | 'line', id: string): string {
    const m = kind === 'story' ? this.story : this.line;
    let a = m.get(id.toLowerCase());
    if (!a) {
      a = `${kind}-${letters(m.size)}`;
      m.set(id.toLowerCase(), a);
      this.back.set(a, id.toLowerCase());
    }
    return a;
  }

  /** Aliases in tool arguments back to ids (and "story-A" inside any string value). */
  resolveArgs(v: unknown): unknown {
    if (typeof v === 'string') {
      const t = v.trim();
      if (ALIAS_RE.test(t)) {
        const id = this.back.get(t);
        if (!id) throw new Error(`unknown name ${t}: only names from earlier results exist`);
        return id;
      }
      return v;
    }
    if (Array.isArray(v)) return v.map((x) => this.resolveArgs(x));
    if (v && typeof v === 'object')
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.resolveArgs(x)]));
    return v;
  }

  private register(o: Record<string, any>): number {
    const url = String(o.url);
    let s = this.byUrl.get(url);
    const rank = DATE_KEYS.findIndex((k) => typeof o[k] === 'string');
    // a headline's own timestamp beats the day its story began, which beats an alert slice
    if (s && rank >= 0 && rank < (this.rank.get(url) ?? 99)) {
      const when = o[DATE_KEYS[rank]] as string;
      s.ts = when;
      s.date = when.slice(0, 10);
      this.rank.set(url, rank);
    }
    if (s && !s.story && typeof o.story === 'string' && UUID_RE.test(o.story)) {
      s.story = this.alias('story', o.story);
      s.storyId = o.story;
    }
    if (!s) {
      const when = DATE_KEYS.map((k) => o[k]).find((x) => typeof x === 'string') as string | undefined;
      const story = typeof o.story === 'string' && UUID_RE.test(o.story) ? o.story : null;
      s = {
        n: this.sources.length + 1,
        url,
        title: String(o.title),
        outlet: (o.outlet ?? o.source ?? null) as string | null,
        date: when ? when.slice(0, 10) : '',
        ts: when ?? null,
        story: story ? this.alias('story', story) : null,
        storyId: story ?? '',
      };
      this.sources.push(s);
      this.byUrl.set(url, s);
      this.rank.set(url, rank < 0 ? 99 : rank);
    }
    return s.n;
  }

  /** Replace ids, number the headlines, shorten timestamps, drop nulls; collect numbers and dates. */
  present(v: unknown, key = ''): unknown {
    if (v === null || v === undefined) return undefined;
    if (typeof v === 'number') {
      this.numbers.add(String(v));
      if (!Number.isInteger(v)) this.numbers.add(String(Math.round(v * 100) / 100));
      return v;
    }
    if (typeof v === 'string') {
      if (UUID_RE.test(v)) return this.alias(['id', 'mergedInto', 'storyline'].includes(key) ? 'line' : 'story', v);
      const m = ISO_RE.exec(v);
      if (m) {
        this.dates.add(m[1]);
        this.addTime(m[2]);
        return `${m[1]} ${m[2]}Z`;
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(v)) this.dates.add(v);
      return v;
    }
    if (Array.isArray(v)) return v.map((x) => this.present(x, key)).filter((x) => x !== undefined);
    if (typeof v === 'object') {
      const o = v as Record<string, any>;
      const out: Record<string, unknown> = {};
      if (typeof o.url === 'string' && typeof o.title === 'string') out.n = this.register(o);
      for (const [k, x] of Object.entries(o)) {
        if (DROP.has(k)) continue;
        const p = this.present(x, k);
        if (p !== undefined) out[k] = p;
      }
      return out;
    }
    return v;
  }

  private addTime(hhmm: string) {
    for (const x of hhmm.split(':')) {
      this.numbers.add(String(Number(x)));
      this.numbers.add(x);
    }
  }

  /** Marks the sources whose number appears in the text the model will read. */
  markShown(text: string) {
    for (const m of text.matchAll(/"n":(\d+)/g)) this.shown.add(Number(m[1]));
  }
}


export interface RegistrySnapshot {
  sources: ResearchSource[];
  rank: Record<string, number>;
  story: Record<string, string>;
  line: Record<string, string>;
  numbers: string[];
  dates: string[];
  shown: number[];
}
