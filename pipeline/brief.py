"""The brief: top stories of a run, facts only.

Code builds the skeleton (coverage numbers, trend label, headlines with outlets).
Haiku fills only four text slots per story (title, what, where, bottom_line), and only
from that story's own headlines. There is no confirmation, no prediction, no analyst
judgment, and no field that isn't backed by the input (no vessels, prices, coordinates).

Saved as data/briefs/<run_id>.input.json (skeleton + headlines, so a brief can be
regenerated without rerunning the sampler) and data/briefs/<run_id>.json (the result).
"""
from __future__ import annotations

import logging
import math
from datetime import datetime, timezone

from pydantic import BaseModel, Field

log = logging.getLogger("pipeline.brief")

SYSTEM = """You write one entry of a maritime-chokepoint news brief from a list of headlines about a single story.
Use only facts that are stated in those headlines. Do not add details, numbers, names, places, causes or context that are not in them.
Do not predict, do not say what to watch next, and do not judge whether a claim is true or confirmed: report what the headlines say and who says it.
Fields:
- title: a short headline for the story (max 12 words).
- what: what happened, in one short phrase.
- where: the place or places named in the headlines, in one short phrase. If none is named, write "Not stated".
- bottom_line: one plain sentence with the main fact."""


class Slots(BaseModel):
    title: str = Field(min_length=1)
    what: str = Field(min_length=1)
    where: str = Field(min_length=1)
    bottom_line: str = Field(min_length=1)


def trend(velocity: float, cfg: dict) -> dict:
    """Wording is mapped here, never by the model. Same thresholds as sampler/write_report.momentum_label."""
    if not velocity:
        return {"label": "Steady", "multiple": 1.0, "text": "Steady"}
    mult = math.exp(velocity)
    if mult >= cfg["momentum_surging"]:
        label, text = "Escalating", f"Escalating: about {round(mult, 1):g}× its share of earlier coverage"
    elif mult > 1:
        label, text = "Rising", f"Rising: about {round(mult, 1):g}× its share of earlier coverage"
    elif mult <= cfg["momentum_fading_fast"]:
        label, text = "Fading fast", f"Fading fast: down to about {mult:.0%} of its earlier share"
    else:
        label, text = "Fading", f"Fading: down to about {mult:.0%} of its earlier share"
    return {"label": label, "multiple": round(mult, 2), "text": text}


def build_skeleton(clusters: list[dict], cfg: dict) -> list[dict]:
    """Everything that code (not the model) fills in, for the top `stories` clusters."""
    out = []
    for c in clusters[: cfg["stories"]]:
        reps = c.get("representatives", [])
        out.append({
            "rank": c["rank"], "cluster_id": c["cluster_id"], "keywords": c["keywords"],
            "coverage": {"headlines": c["size"], "stories": c["n_stories"], "outlets": c["n_sources"]},
            "trend": trend(c.get("velocity", 0.0), cfg),
            "headlines": [{"text": h["text"], "outlets": h.get("sources", [])[:3]}
                          for h in reps[: cfg["headlines_per_story"]]],
            "model_input": [h["text"] for h in reps],  # every representative, for the model's eyes only
        })
    return out


def _slots_for(client, cfg: dict, story: dict) -> Slots:
    prompt = ("Story keywords: " + story["keywords"] + "\nHeadlines:\n" +
              "\n".join(f"- {t}" for t in story["model_input"]))
    last: Exception | None = None
    for _attempt in range(2):  # one retry
        try:
            r = client.messages.parse(model=cfg["model"], max_tokens=cfg["max_tokens"], system=SYSTEM,
                                      messages=[{"role": "user", "content": prompt}], output_format=Slots)
            if getattr(r, "stop_reason", None) == "refusal":
                raise RuntimeError("model refused this story")
            if r.parsed_output is None:
                raise ValueError("no parsed output")
            return r.parsed_output
        except Exception as e:
            last = e
            log.warning("brief slots failed (%s): %s", type(e).__name__, str(e)[:200])
    raise last  # type: ignore[misc]


def make_client():
    import anthropic
    return anthropic.Anthropic()  # credentials from ANTHROPIC_API_KEY (or an `ant auth login` profile)


def fill_brief(brief_input: dict, cfg: dict, client=None) -> dict:
    """Skeleton + Haiku slots -> brief record. status 'ok' only if every story got its slots."""
    now = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    brief = {"run_id": brief_input["run_id"], "window_end": brief_input["window_end"], "model": cfg["model"],
             "generated_at": now, "status": "ok", "error": None, "stories": []}
    try:
        client = client or make_client()
    except Exception as e:
        brief.update(status="failed", error=f"{type(e).__name__}: {e}"[:500])
        client = None
    for story in brief_input["stories"]:
        entry = {k: v for k, v in story.items() if k != "model_input"}
        entry["slots"] = None
        if client is not None:
            try:
                entry["slots"] = _slots_for(client, cfg, story).model_dump()
            except Exception as e:
                brief.update(status="failed", error=f"story #{story['rank']}: {type(e).__name__}: {e}"[:500])
        brief["stories"].append(entry)
    return brief


def generate_brief(store, run_id: str, end: datetime, clusters: list[dict], cfg: dict, client=None) -> dict:
    brief_input = {"run_id": run_id, "window_end": end.strftime("%Y-%m-%dT%H:%M:%SZ"),
                   "stories": build_skeleton(clusters, cfg)}
    store.write_brief_input(run_id, brief_input)
    brief = fill_brief(brief_input, cfg, client)
    store.write_brief(run_id, brief)
    return brief


def regenerate_brief(store, run_id: str, cfg: dict, client=None) -> dict | None:
    brief_input = store.read_brief_input(run_id)
    if brief_input is None:
        return None
    brief = fill_brief(brief_input, cfg, client)
    store.write_brief(run_id, brief)
    return brief
