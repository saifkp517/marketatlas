"""Write paste-ready text files (one per storyline) with everything we know:
when, where (with coordinates), who (GDELT actors, people, orgs), what (CAMEO
event types, severity), tone and outlets. Paste a file into a fresh
Claude chat and ask questions.

  python dump.py                                  # -> out/dump/*.md
  python dump.py storyline=3 heads=10             # one storyline, more headlines
  python dump.py other=30                         # also dump top 30 non-storyline stories

Run after cluster.py and storylines.py.
"""
import csv, json, os, re, sys
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
CFG = dict(
    stories=os.path.join(HERE, 'out', 'stories.json'),
    storylines=os.path.join(HERE, 'out', 'storylines.json'),
    data=os.path.join(HERE, '..', 'hormuz-15d'),
    out=os.path.join(HERE, 'out', 'dump'),
    storyline=0,   # >0: only this storyline
    heads=8,       # headlines listed per story (with time + outlet)
    top=6,         # items per list (places, actors, people...)
    other=20,      # largest stories outside storylines -> other.md
    min_conf=0,    # min article_event confidence to count an event
)
STR_KEYS = {'stories', 'storylines', 'data', 'out'}

CAMEO_ROOT = {
    '01': 'public statement', '02': 'appeal', '03': 'intent to cooperate', '04': 'consult',
    '05': 'diplomatic cooperation', '06': 'material cooperation', '07': 'provide aid', '08': 'yield',
    '09': 'investigate', '10': 'demand', '11': 'disapprove', '12': 'reject', '13': 'threaten',
    '14': 'protest', '15': 'show of force', '16': 'reduce relations', '17': 'coerce',
    '18': 'assault', '19': 'fight', '20': 'mass violence'}
CAMEO = {
    '010': 'make statement', '012': 'pessimistic comment', '013': 'optimistic comment', '014': 'consider policy',
    '015': 'acknowledge responsibility', '016': 'deny responsibility', '020': 'appeal', '036': 'express intent to meet',
    '040': 'consult', '042': 'make visit', '043': 'host visit', '046': 'negotiate', '051': 'praise',
    '057': 'sign agreement', '061': 'economic cooperation', '062': 'military cooperation', '070': 'provide aid',
    '090': 'investigate', '100': 'demand', '111': 'criticize', '112': 'accuse', '120': 'reject',
    '128': 'defy norms', '130': 'threaten', '138': 'threaten military force', '140': 'protest',
    '150': 'show of force', '154': 'mobilize armed forces', '160': 'reduce relations', '163': 'impose embargo/sanctions',
    '170': 'coerce', '172': 'impose restrictions', '173': 'arrest/detain', '174': 'expel', '175': 'repression',
    '180': 'unconventional violence', '181': 'abduct/hijack', '183': 'bombing', '186': 'assassinate',
    '190': 'conventional military force', '191': 'blockade', '192': 'occupy territory',
    '193': 'fight with small arms', '194': 'fight with artillery/tanks', '195': 'aerial weapons strike',
    '196': 'violate ceasefire', '200': 'mass violence'}
QUAD = {'1': 'verbal coop', '2': 'material coop', '3': 'verbal conflict', '4': 'material conflict'}


def arr(s):
    """Postgres text[] literal -> list."""
    s = (s or '').strip()
    if len(s) < 2 or s == '{}':
        return []
    return [x.strip('"') for x in re.findall(r'"(?:[^"\\]|\\.)*"|[^,{}]+', s[1:-1])]


def clean(t):
    return re.sub(r'\s+[-|—]\s+[^-|—]{2,40}$', '', t).strip()


def event_name(code):
    return CAMEO.get(code) or CAMEO.get(code[:3]) or CAMEO_ROOT.get(code[:2], code)


def fmt(counter, n, w=False):
    return ', '.join(f'{k} ({v})' for k, v in counter.most_common(n)) or '-'


def load(c):
    arts = {}
    with open(os.path.join(c['data'], 'articles.csv')) as f:
        for r in csv.DictReader(f):
            arts[r['id']] = r
    ev = {}
    with open(os.path.join(c['data'], 'gdelt_events.csv')) as f:
        for r in csv.DictReader(f):
            ev[r['global_event_id']] = r
    a2e = defaultdict(list)
    with open(os.path.join(c['data'], 'article_events.csv')) as f:
        for r in csv.DictReader(f):
            if float(r['confidence'] or 0) >= c['min_conf'] and r['global_event_id'] in ev:
                a2e[r['article_id']].append(r['global_event_id'])
    return arts, ev, a2e


def story_text(s, arts, ev, a2e, c):
    mem = sorted(s['members'], key=lambda m: m['ts'])
    places, orgs, persons, outlets, tones = Counter(), Counter(), Counter(), Counter(), []
    eids = set()
    for m in mem:
        a = arts.get(m['id'], {})
        places.update(set(p.split(',')[0] for p in arr(a.get('places'))))
        orgs.update(set(arr(a.get('orgs'))))
        persons.update(set(arr(a.get('persons'))))
        outlets[a.get('source', '?')] += 1
        if a.get('tone'):
            tones.append(float(a['tone']))
        eids.update(a2e.get(m['id'], []))

    geo, pairs, kinds, quads, gold, edates = Counter(), Counter(), Counter(), Counter(), [], Counter()
    coords = {}
    for e in (ev[i] for i in eids):
        w = int(e['num_mentions'] or 1)
        if e['action_geo_name']:
            geo[e['action_geo_name']] += w
            if e['action_geo_lat']:
                coords[e['action_geo_name']] = f"{float(e['action_geo_lat']):.2f},{float(e['action_geo_lon']):.2f}"
        a1 = e['actor1_name'] or e['actor1_country'] or '?'
        a2 = e['actor2_name'] or e['actor2_country'] or '-'
        pairs[f"{a1} -> {a2}"] += w
        kinds[f"{event_name(e['event_code'])} [{e['event_code']}]"] += w
        quads[QUAD.get(e['quad_class'], e['quad_class'])] += w
        if e['goldstein']:
            gold.append((float(e['goldstein']), w))
        edates[e['event_date']] += w

    seen, heads = set(), []
    for m in mem:
        t = clean(m['title'])
        if t.lower() not in seen:
            seen.add(t.lower())
            a = arts.get(m['id'], {})
            heads.append(f"  - {m['ts'][:16]} | {a.get('source', '')} | {t}")
    if len(heads) > c['heads']:
        step = (len(heads) - 1) / (c['heads'] - 1)
        heads = [heads[round(i * step)] for i in range(c['heads'])]

    g = sum(v * w for v, w in gold) / sum(w for _, w in gold) if gold else None
    tone = sum(tones) / len(tones) if tones else None
    out = [
        f"### [S{s['id']}] {clean(s['headline'])}",
        f"- When: first seen {s['first']} UTC, last {s['last']} UTC; GDELT event dates: {fmt(edates, 5)}",
        f"- Size: {s['articles']} articles from {s['outlets']} outlets; {len(eids)} linked GDELT events",
        f"- Where (event locations, by mentions): " + (', '.join(
            f"{k} [{coords.get(k, '?')}] ({v})" for k, v in geo.most_common(c['top'])) or '-'),
        f"- Places named in articles: {fmt(places, c['top'])}",
        f"- Who did what to whom (GDELT actors): {fmt(pairs, c['top'])}",
        f"- Event types (CAMEO): {fmt(kinds, c['top'])}",
        f"- Conflict vs cooperation: {fmt(quads, 4)}; severity (Goldstein -10..+10): "
        f"{f'{g:.1f}' if g is not None else '-'}; article tone: {f'{tone:.1f}' if tone is not None else '-'}",
        f"- People: {fmt(persons, c['top'])}",
        f"- Organizations: {fmt(orgs, c['top'])}",
        f"- Top outlets: {fmt(outlets, 5)}",
        f"- Headlines (time UTC | outlet | headline):",
        *heads,
    ]
    return '\n'.join(out)


HEADER = """# News data dump
Each story is one news event, clustered from many articles. A storyline is a chain of related stories.
Fields: "Where" = GDELT-coded event locations [lat,lon] (mention counts). "Who did what to whom" = GDELT actor1 -> actor2.
CAMEO = GDELT event type code. Goldstein = severity (-10 most conflictual, +10 most cooperative).
GDELT fields are machine-coded and noisy: trust the headlines first. Attribution matters: "X says" is a claim, not a fact.
When answering, cite stories like [S91]. Data covers up to {asof} UTC.
"""


def main(argv):
    c = dict(CFG)
    for a in argv:
        k, v = a.split('=', 1)
        c[k] = v if k in STR_KEYS else type(CFG[k])(float(v))
    stories = {s['id']: s for s in json.load(open(c['stories']))['stories']}
    lines = json.load(open(c['storylines']))['storylines']
    arts, ev, a2e = load(c)
    asof = max(s['last'] for s in stories.values())
    os.makedirs(c['out'], exist_ok=True)

    used = set()
    for l in sorted(lines, key=lambda l: -len(l['stories'])):
        used.update(x['id'] for x in l['stories'])
        if c['storyline'] and l['id'] != c['storyline']:
            continue
        body = [HEADER.format(asof=asof),
                f"## STORYLINE L{l['id']}: {l['name']}",
                f"{l['incidents']} stories; gap between last two {l['last_gap_days']}d vs average "
                f"{l['mean_gap_days']}d (rule-based pace label: {l['label']}, unreliable)\n"]
        body += [story_text(stories[x['id']], arts, ev, a2e, c) + '\n'
                 for x in sorted(l['stories'], key=lambda x: x['first']) if x['id'] in stories]
        p = os.path.join(c['out'], f"storyline_{l['id']}.md")
        open(p, 'w').write('\n'.join(body))
        print(f"{p}: {len(l['stories'])} stories, {os.path.getsize(p) // 4:,} tokens approx")

    if c['other'] and not c['storyline']:
        rest = sorted((s for s in stories.values() if s['id'] not in used),
                      key=lambda s: -s['articles'])[:c['other']]
        body = [HEADER.format(asof=asof), '## OTHER STORIES (not in any storyline)\n']
        body += [story_text(s, arts, ev, a2e, c) + '\n' for s in sorted(rest, key=lambda s: s['first'])]
        p = os.path.join(c['out'], 'other.md')
        open(p, 'w').write('\n'.join(body))
        print(f"{p}: {len(rest)} stories, {os.path.getsize(p) // 4:,} tokens approx")


if __name__ == '__main__':
    main(sys.argv[1:])
