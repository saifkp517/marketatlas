#!/usr/bin/env bash
# Export one project from a restored VPS dump into a self-contained dataset folder.
#   ./export_dataset.sh [project-id] [out-dir] [database-url]
set -euo pipefail
P=${1:-e9912262-863e-40d1-8e5c-096380b4c106}
OUT=${2:-$(dirname "$0")/hormuz-15d}
U=${3:-$(grep ^DATABASE_URL "$(dirname "$0")/../backend/.env" | cut -d= -f2- | sed 's#/marketatlas$#/marketatlas_vps#')}
mkdir -p "$OUT"
q() { psql "$U" -qc "\copy ($1) TO '$OUT/$2' CSV HEADER"; }
q "SELECT gkg_record_id AS id, COALESCE(ts, created_at) AS ts, source, url, title, places, orgs, persons,
          countries, themes, tone, embedding::text AS embedding
     FROM article WHERE project_id='$P' AND embedding IS NOT NULL AND title<>'' ORDER BY 2, 1" _raw_articles.csv
q "SELECT article_id, global_event_id, confidence FROM article_event WHERE project_id='$P' ORDER BY 1, 2" article_events.csv
q "SELECT * FROM gdelt_event WHERE global_event_id IN (SELECT global_event_id FROM article_event WHERE project_id='$P') ORDER BY 1" gdelt_events.csv
q "SELECT gkg_record_id AS id, slice_ts, stage, title, url FROM dropped_article WHERE project_id='$P' ORDER BY 2, 1" dropped_articles.csv
# split embeddings into a row-aligned float32 .npy; articles.csv keeps everything else
"$(dirname "$0")/clustering/.venv/bin/python" - "$OUT" <<'PY'
import csv, sys, os, numpy as np
out = sys.argv[1]; csv.field_size_limit(1 << 30)
src = os.path.join(out, '_raw_articles.csv')
with open(src, newline='') as f, open(os.path.join(out, 'articles.csv'), 'w', newline='') as g:
    r = csv.DictReader(f); cols = [c for c in r.fieldnames if c != 'embedding']
    w = csv.DictWriter(g, cols); w.writeheader(); vecs = []
    for row in r:
        vecs.append(np.array(row.pop('embedding')[1:-1].split(','), dtype=np.float32)); w.writerow(row)
np.save(os.path.join(out, 'embeddings.npy'), np.stack(vecs)); os.remove(src)
print(len(vecs), 'articles')
PY
