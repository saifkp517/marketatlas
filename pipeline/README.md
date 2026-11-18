# pipeline

Runs the whole flow by calling the **source** and **sampler** HTTP APIs. It imports nothing from either module. It is also the **backend the frontend talks to**: a scheduled run builds a brief (Haiku fills text slots in a code-built skeleton) and `api.py` (:8003) serves it.

```
source API (:8001)  ->  pipeline  ->  sampler API (:8002)  ->  pipeline  ->  article text  ->  data/
  GET /articles                        POST /runs, GET /runs/{id}/clusters       trafilatura
```

| Module | API file | Port | Endpoints |
|---|---|---|---|
| source | `source/api.py` | 8001 | `GET /health`, `/status`, `/articles` |
| sampler | `sampler/api.py` | 8002 | `GET /health`, `POST /runs`, `GET /runs/{id}`, `GET /runs/{id}/clusters` |

Each API runs in its own venv. Interactive docs: http://127.0.0.1:8001/docs and :8002/docs.

## Use

```bash
pipeline/services.sh start                       # starts all three APIs (source, sampler, pipeline) (stop / status / restart also work)
pipeline/.venv/bin/python pipeline/run.py        # last 24 h
pipeline/.venv/bin/python pipeline/run.py --hours 6 --top-n 5
pipeline/.venv/bin/python pipeline/run.py --start 2026-11-14T00:00:00Z --end 2026-11-15T00:00:00Z
```

Settings are in `config.toml`. Re-running the same window reuses the same `run_id` and overwrites its own files.

## Output (`data/`)

- `clusters/date=…/<run_id>.parquet`: one row per important cluster (rank, score, keywords, member article ids, zone groups, buckets).
- `articles/date=…/<run_id>.parquet`: one row per article URL tried, with `status` (`ok` / `failed`), a failure `reason` (`blocked`, `robots`, `http_404`, `timeout`, `too_short`, ...) and the full `text`.
- `pipeline.duckdb`: `runs` table plus views `clusters`, `articles`, `cluster_articles`.

```bash
pipeline/.venv/bin/python -c "import duckdb; print(duckdb.connect('pipeline/data/pipeline.duckdb', read_only=True).sql('select rank, keywords, url, left(text, 200) from cluster_articles where status = \'ok\' limit 5'))"
```

Article fetching honours robots.txt, sends one request at a time per site, and reuses text fetched in earlier runs.

## Brief

After each run the top 3 stories become a brief (`brief.py`): code fills coverage numbers, the trend label and the headlines; Haiku (`claude-haiku-5-5`) writes only `title`, `what`, `where` and `bottom_line` from that story's own headlines. Facts only: no verdicts, predictions or invented fields. Saved to `data/briefs/<run_id>.json` (and `.input.json`, so `POST /briefs/{run_id}/regenerate` needs no sampler rerun). A failed brief (no key, invalid output twice, refusal) is stored with `status: "failed"` and never fails the run. Set `ANTHROPIC_API_KEY` in the environment or in `pipeline/.env`.

## API (frontend-facing, :8003, docs at /docs)

`GET /briefs/latest` is the frontend's main call. Also `POST /runs`, `GET /runs`, `/runs/{id}`, `/runs/{id}/clusters`, `/runs/{id}/articles`, `/briefs/{run_id}`, `POST /briefs/{run_id}/regenerate`. CORS origins: `[api] cors_origins` in `config.toml`.

## Schedule

`deploy/` has a systemd service + timer (every 30 min, at :07 and :37 UTC) and a crontab alternative. They are not installed for you:

```bash
sudo cp pipeline/deploy/systemd/pipeline-run.* /etc/systemd/system/   # adjust paths first
sudo systemctl daemon-reload && sudo systemctl enable --now pipeline-run.timer
```
