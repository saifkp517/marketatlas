"""
MarketAtlas story clustering, offline. Replays a dataset oldest to newest, exactly as the live
pipeline would see it (no future information), and writes the stories out for inspection and
for later stages (storylines, LLM summaries).

The algorithm ("anchored centroid"):
  For each article, candidate stories are active ones seen in the last window_h hours whose
  ANCHOR (the founding headline's embedding, never updated) is within anchor_floor of it.
    score = cos(article, centroid) + entity bonus + event bonus
  Join the best story if score >= attach, else start a new story.
  - centroid: time-decayed mean of members, weight halves every half_life_h
  - entity bonus: IDF-weighted over shared places/orgs/persons, so "Iran" or "Hormuz" are
    worth ~nothing and a rare port or vessel name counts; DF is counted only over articles
    already seen (online, last idf_days)
  - event bonus: the article and story share a GDELT GlobalEventID
  - a near-copy (cos >= dup to any row already in the story) is a dup: counted, centroid untouched
  - optional max_age_h: a story stops taking articles this long after its first one
  Nightly (merge_hour UTC): merge active stories whose centroids AND anchors are >= merge.
  With merge_gap_h, only stories that started within merge_gap_h of each other merge, and their
  anchors need only merge_anchor_low (same incident reported in different words, same time).
  Stories unseen for window_h go dormant.

  --preset old   reproduces the production rules before the anchor change (flat 0.05 bonus for
                 any shared place/org, no anchor, no events, centroid-only merge)

Usage:
    python cluster.py                                  # recommended defaults
    python cluster.py --preset old                     # production baseline
    python cluster.py anchor_floor=0.7 max_age_h=96    # override any CFG key
    python cluster.py --dump 0                         # list every headline of the biggest story
    python cluster.py data=/kaggle/input/hormuz-15d out=/kaggle/working/run1

Needs numpy only. Data layout: see the dataset README.
"""
import csv, json, math, os, sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
CFG = dict(
    data=os.path.join(HERE, '..', 'hormuz-15d'),
    out=os.path.join(HERE, 'out'),
    attach=0.75,        # score needed to join a story
    anchor_floor=0.65,  # cos(article, story anchor) needed to be a candidate; -1 = off
    entity_mode='idf',  # 'idf' | 'flat' (old: +bonus for any shared place/org) | 'off'
    entity_bonus=0.05,  # max entity bonus
    idf_full=12.0,      # summed IDF of shared entities that earns the full bonus
    idf_min=3.0,        # entities rarer than this (IDF >= idf_min) count at all
    idf_days=30,        # DF window
    event_bonus=0.03,   # shared GDELT GlobalEventID; 0 = off
    dup=0.90,           # near-copy threshold
    window_h=72,        # candidates: stories seen in the last window_h hours; also dormancy
    half_life_h=24,     # centroid memory
    max_age_h=96,       # 0 = off; else a story stops taking articles after this many hours
    merge=0.85,         # nightly merge threshold; 2 = off
    merge_anchor=1,     # 1: anchors must also match to merge
    merge_gap_h=12,     # 0 = off; else merge only stories that started within this many hours
                        # of each other, and then anchors need only merge_anchor_low
    merge_anchor_low=0.7,
    merge_hour=3,       # UTC hour of the nightly job
)
PRESETS = {
    'old': dict(anchor_floor=-1, entity_mode='flat', event_bonus=0, merge_anchor=0, max_age_h=0,
                merge_gap_h=0),
}
STR_KEYS = {'data', 'out', 'entity_mode'}

csv.field_size_limit(1 << 30)


# ---------- data ----------

def pg_array(s):
    """Postgres text[] literal {a,"b, c"} -> list of str."""
    if not s or s == '{}':
        return []
    out, cur, q, i, body = [], '', False, 0, s[1:-1]
    while i < len(body):
        ch = body[i]
        if q:
            if ch == '\\':
                i += 1; cur += body[i]
            elif ch == '"':
                q = False
            else:
                cur += ch
        elif ch == '"':
            q = True
        elif ch == ',':
            out.append(cur); cur = ''
        else:
            cur += ch
        i += 1
    out.append(cur)
    return [x for x in out if x and x != 'NULL']


def hours(ts):
    return datetime.fromisoformat(ts.replace('+00', '+00:00') if ts.endswith('+00') else ts).timestamp() / 3600.0


def load(path):
    vecs = np.load(os.path.join(path, 'embeddings.npy'))
    events = defaultdict(set)
    with open(os.path.join(path, 'article_events.csv'), newline='') as f:
        for r in csv.DictReader(f):
            events[r['article_id']].add(int(r['global_event_id']))
    rows = []
    with open(os.path.join(path, 'articles.csv'), newline='') as f:
        for i, r in enumerate(csv.DictReader(f)):
            rows.append(dict(
                id=r['id'], ts=hours(r['ts']), source=r['source'], title=r['title'], url=r['url'],
                places=set(pg_array(r['places'])), orgs=set(pg_array(r['orgs'])),
                persons=set(pg_array(r['persons'])), vec=vecs[i], events=events.get(r['id'], set()),
            ))
    rows.sort(key=lambda r: (r['ts'], r['id']))
    return rows


def day(h, fmt='%m-%d'):
    return datetime.fromtimestamp(h * 3600, timezone.utc).strftime(fmt)


# ---------- online document frequency ----------

class DF:
    """Entity document frequency over articles seen in the last `days` days."""

    def __init__(self, days):
        self.span, self.seen, self.df, self.n = days * 24, [], Counter(), 0

    def add(self, t, ents):
        self.seen.append((t, ents)); self.df.update(ents); self.n += 1
        while self.seen and self.seen[0][0] < t - self.span:
            _, old = self.seen.pop(0); self.df.subtract(old); self.n -= 1

    def idf(self, e):
        return math.log((self.n + 1) / (self.df[e] + 1))


def ents(a):
    return {'p:' + x for x in a['places']} | {'o:' + x for x in a['orgs']} | {'n:' + x for x in a['persons']}


# ---------- clustering ----------

class Story:
    _ids = 0

    def __init__(self, a):
        Story._ids += 1
        self.id = Story._ids
        self.anchor = a['vec'].copy(); self.centroid = a['vec'].copy()
        self.weight, self.upd = 1.0, a['ts']
        self.first = self.last = a['ts']
        self.members, self.dups, self.rows = [a], [], [a['vec']]
        self.places, self.orgs = set(a['places']), set(a['orgs'])
        self.ents, self.events = ents(a), set(a['events'])
        self.active, self.merged_into = True, None

    def blend(self, v, t, hl):
        late = t < self.upd
        decay = 1.0 if late else 0.5 ** ((t - self.upd) / hl)
        vw = 0.5 ** ((self.upd - t) / hl) if late else 1.0
        w = self.weight * decay
        m = self.centroid * w + v * vw
        self.centroid = m / np.linalg.norm(m)
        self.weight, self.upd = w + vw, (self.upd if late else t)


def entity_bonus(s, a, ea, df, c):
    if c['entity_mode'] == 'flat':
        return c['entity_bonus'] if (s.places & a['places']) or (s.orgs & a['orgs']) else 0.0
    if c['entity_mode'] != 'idf':
        return 0.0
    w = sum(i for i in (df.idf(e) for e in s.ents & ea) if i >= c['idf_min'])
    return c['entity_bonus'] * min(1.0, w / c['idf_full'])


def nightly_merge(stories, c, log):
    act = sorted((s for s in stories if s.active), key=lambda s: (-len(s.members), s.first, s.id))
    for keep in act:
        if not keep.active:
            continue
        for o in act:
            if o is keep or not o.active:
                continue
            if float(keep.centroid @ o.centroid) < c['merge']:
                continue
            need = c['merge']
            if c['merge_gap_h']:
                if abs(keep.first - o.first) > c['merge_gap_h']:
                    continue
                need = c['merge_anchor_low']
            if c['merge_anchor'] and float(keep.anchor @ o.anchor) < need:
                continue
            # blend centroids at the later timestamp, each by its decayed weight
            t = max(keep.upd, o.upd)
            wa = keep.weight * 0.5 ** ((t - keep.upd) / c['half_life_h'])
            wb = o.weight * 0.5 ** ((t - o.upd) / c['half_life_h'])
            m = keep.centroid * wa + o.centroid * wb
            keep.centroid, keep.weight, keep.upd = m / np.linalg.norm(m), wa + wb, t
            keep.members += o.members; keep.dups += o.dups; keep.rows += o.rows
            keep.places |= o.places; keep.orgs |= o.orgs; keep.ents |= o.ents; keep.events |= o.events
            keep.first, keep.last = min(keep.first, o.first), max(keep.last, o.last)
            o.active, o.merged_into = False, keep.id
            log.append((keep.id, o.id))


def run(rows, c):
    Story._ids = 0
    stories, df, merges = [], DF(c['idf_days']), []
    next_night = None
    for a in rows:
        t, v = a['ts'], a['vec']
        # nightly job(s) due before this article
        if next_night is None:
            next_night = (math.floor((t - c['merge_hour']) / 24) + 1) * 24 + c['merge_hour']
        while t >= next_night:
            for s in stories:
                if s.active and s.last <= next_night - c['window_h']:
                    s.active = False
            if c['merge'] <= 1:
                nightly_merge(stories, c, merges)
            next_night += 24

        ea = ents(a)
        best, best_s = None, -9.0
        for s in stories:
            if not s.active or s.last <= t - c['window_h']:
                continue
            if c['max_age_h'] and t - s.first > c['max_age_h']:
                continue
            if float(s.anchor @ v) < c['anchor_floor']:
                continue
            sc = float(s.centroid @ v) + entity_bonus(s, a, ea, df, c)
            if c['event_bonus'] and s.events & a['events']:
                sc += c['event_bonus']
            if sc > best_s:
                best, best_s = s, sc

        if best is not None and best_s >= c['attach']:
            s = best
            if float(np.max(np.stack(s.rows) @ v)) >= c['dup']:
                s.dups.append(a); a['role'] = 'dup'
            else:
                s.blend(v, t, c['half_life_h']); s.members.append(a); a['role'] = 'attached'
            s.rows.append(v)
            s.places |= a['places']; s.orgs |= a['orgs']; s.ents |= ea; s.events |= a['events']
            s.first, s.last = min(s.first, t), max(s.last, t)
        else:
            s = Story(a); stories.append(s); a['role'] = 'created'
        a['story'] = s
        df.add(t, ea)
    return [s for s in stories if s.merged_into is None], merges


# ---------- output ----------

def metrics(stories):
    sizes = sorted((len(s.members) for s in stories), reverse=True)
    p10 = [float(np.percentile(np.stack([m['vec'] for m in s.members]) @ s.anchor, 10))
           for s in stories if len(s.members) >= 5]
    big = [s for s in stories if len(s.members) >= 5]
    return dict(
        stories=len(stories), singletons=sum(1 for x in sizes if x == 1), largest=sizes[0],
        top5_share=round(sum(sizes[:5]) / sum(sizes), 3),
        mean_p10_anchor=round(float(np.mean(p10)), 3) if p10 else None,
        max_span_days=round(max((s.last - s.first) / 24 for s in big), 1) if big else 0,
    )


def write(stories, merges, rows, c):
    os.makedirs(c['out'], exist_ok=True)
    into = dict(merges and [(o, k) for k, o in merges])  # absorbed id -> survivor id
    with open(os.path.join(c['out'], 'assignments.csv'), 'w', newline='') as f:
        w = csv.writer(f); w.writerow(['article_id', 'ts', 'story_id', 'role', 'title'])
        for a in rows:
            sid = a['story'].id
            while sid in into:
                sid = into[sid]
            w.writerow([a['id'], day(a['ts'], '%Y-%m-%d %H:%M'), sid, a['role'], a['title']])
    out = []
    for s in sorted(stories, key=lambda s: -len(s.members)):
        ent = Counter(e for m in s.members for e in ents(m))
        out.append(dict(
            id=s.id, headline=s.members[0]['title'], articles=len(s.members), dups=len(s.dups),
            first=day(s.first, '%Y-%m-%d %H:%M'), last=day(s.last, '%Y-%m-%d %H:%M'),
            outlets=len({m['source'] for m in s.members + s.dups}),
            top_entities=[e for e, _ in ent.most_common(10)], gdelt_events=len(s.events),
            members=[dict(id=m['id'], ts=day(m['ts'], '%Y-%m-%d %H:%M'), title=m['title'],
                          anchor_cos=round(float(m['vec'] @ s.anchor), 3)) for m in s.members],
        ))
    with open(os.path.join(c['out'], 'stories.json'), 'w') as f:
        json.dump(dict(config=c, metrics=metrics(stories), merges=merges, stories=out), f, indent=1)


def report(stories, c, show=15):
    print('config:', {k: v for k, v in c.items() if k not in ('data', 'out')})
    print('metrics:', metrics(stories))
    for s in sorted(stories, key=lambda s: -len(s.members))[:show]:
        p10 = float(np.percentile(np.stack([m['vec'] for m in s.members]) @ s.anchor, 10))
        print(f"{len(s.members):5} (+{len(s.dups)} dup) {day(s.first)}..{day(s.last)}  "
              f"p10_anchor={p10:.2f}  {s.members[0]['title'][:100]}")


def dump(stories, rank):
    s = sorted(stories, key=lambda s: -len(s.members))[rank]
    print(f"\nstory {s.id}: {len(s.members)} articles")
    for m in sorted(s.members, key=lambda m: m['ts']):
        print(day(m['ts'], '%m-%d %H'), f"{float(m['vec'] @ s.anchor):.2f}", m['title'][:120])


def main(argv):
    c, show, dump_rank = dict(CFG), 15, None
    it = iter(argv)
    for arg in it:
        if arg == '--preset':
            c.update(PRESETS[next(it)])
        elif arg == '--dump':
            dump_rank = int(next(it))
        elif arg == '--show':
            show = int(next(it))
        else:
            k, v = arg.split('=', 1)
            if k not in c:
                sys.exit(f'unknown key {k}')
            c[k] = v if k in STR_KEYS else float(v)
    rows = load(c['data'])
    stories, merges = run(rows, c)
    report(stories, c, show)
    write(stories, merges, rows, c)
    print(f"merges: {len(merges)}  -> wrote {c['out']}/assignments.csv, stories.json")
    if dump_rank is not None:
        dump(stories, dump_rank)


if __name__ == '__main__':
    main(sys.argv[1:])
