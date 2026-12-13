"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, Pause, Play } from "lucide-react";
import { api } from "@/lib/auth-client";
import { useIntel, type BackfillProgress } from "@/lib/intel";
import { projectsPath, refreshProjects, setCollecting, type Project } from "@/lib/projects";
import { mono, outlined } from "@/lib/ui";

// Every project setting that existed before the redesign, in one collapsed drawer: collection
// (play/pause, backfill window), the incident/commentary definition the classifier uses, and the
// coverage config (zones, keyword buckets) with a JSON editor that saves a new version.

type Domain = { version: number; domain: string; incidentDef: string; commentaryDef: string; staleLabels: number } | null;
type Config = { version: number; zones: Record<string, unknown>; markets: Record<string, unknown>; createdAt: string } | null;
type Zones = { zones?: Record<string, { names?: string[]; circle?: { radius_km: number } }>; prefilter_country_codes?: string[] };
type Markets = { buckets?: Record<string, { themes?: string[]; keywords?: string[]; orgs?: string[] }> };

const field =
  "w-full rounded-lg border border-line bg-surface-3 px-3 py-2 text-[13px] text-fg outline-none placeholder:text-fg-4 focus:border-line-strong";
const small = "inline-flex h-8 items-center justify-center px-3 rounded-lg border border-line text-[12.5px] text-fg hover:border-line-strong hover:bg-surface-3 disabled:opacity-50";

export function ConfigDrawer({
  orgId,
  project,
  progress,
  reloadProgress,
}: {
  orgId: string;
  project: Project;
  progress: BackfillProgress | null;
  reloadProgress: () => void;
}) {
  const [open, setOpen] = useState(false);
  const { data: config, reload: reloadConfig } = useIntel<Config>(open ? orgId : undefined, open ? `/projects/${project.id}/config` : null);
  const { data: buckets } = useIntel<Topic[]>(open ? orgId : undefined, open ? `/projects/${project.id}/buckets` : null);
  const topics = buckets ?? [];
  const { data: domain, reload: reloadDomain } = useIntel<Domain>(open ? orgId : undefined, open ? `/projects/${project.id}/domain` : null);
  const paused = progress?.state === "paused" || (!progress && project.fetchPaused);
  const zones = (config?.zones ?? {}) as Zones;
  const markets = (config?.markets ?? {}) as Markets;
  const nZones = Object.keys(zones.zones ?? {}).length;
  const nBuckets = Object.keys(markets.buckets ?? {}).length;

  return (
    <div className="overflow-hidden rounded-xl border border-line bg-surface-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="project-config"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between gap-4 px-5 py-3 text-left transition-colors hover:bg-surface-3"
      >
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <span className="text-[13px] text-fg">Project configuration</span>
          <span className="truncate text-[12px] text-fg-4">
            {paused ? "collection paused" : "collecting"} · {project.backfillDays}-day window
            {topics.length > 0 && ` · ${topics.length} ${topics.length === 1 ? "topic" : "topics"}`}
            {config && (nZones > 0 || nBuckets > 0) && ` · ${nZones} ${nZones === 1 ? "zone" : "zones"} · ${nBuckets} keyword ${nBuckets === 1 ? "bucket" : "buckets"}`}
          </span>
        </span>
        <ChevronDown size={15} strokeWidth={1.5} className={`shrink-0 text-fg-4 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && (
        <div id="project-config" className="divide-y divide-line/60 border-t border-line/60">
          <Collection orgId={orgId} project={project} paused={paused} onChange={reloadProgress} />
          <DomainForm key={domain ? domain.version : "none"} orgId={orgId} project={project} domain={domain} loaded={domain !== undefined} onSaved={reloadDomain} />
          {topics.length > 0 || (config && !nZones && !nBuckets) ? (
            <Topics topics={topics} loaded={buckets !== undefined} />
          ) : (
            <Section title="Coverage (zones and keyword buckets)">
              <Coverage orgId={orgId} project={project} config={config} zones={zones} markets={markets} onSaved={reloadConfig} />
            </Section>
          )}
        </div>
      )}
    </div>
  );
}

/** One full-width section of the read sheet: a faint mono label, an optional right-hand slot. */
function Section({ title, aside, children }: { title: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="min-w-0 px-5 py-5">
      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h3 className={mono}>{title}</h3>
        {aside && <div className="flex flex-wrap items-center gap-2 text-[12px] text-fg-4">{aside}</div>}
      </div>
      {children}
    </section>
  );
}

function useSave() {
  const [state, setState] = useState<{ kind: "idle" | "saving" | "ok" | "error"; msg?: string }>({ kind: "idle" });
  useEffect(() => {
    if (state.kind !== "ok") return;
    const t = setTimeout(() => setState({ kind: "idle" }), 3000);
    return () => clearTimeout(t);
  }, [state.kind]);
  return {
    state,
    run: async (f: () => Promise<{ error: { message: string } | null }>) => {
      setState({ kind: "saving" });
      const { error } = await f();
      setState(error ? { kind: "error", msg: error.message } : { kind: "ok" });
      return !error;
    },
  };
}

function Status({ s }: { s: ReturnType<typeof useSave>["state"] }) {
  if (s.kind === "error") return <span role="alert" className="text-[12px] text-danger">{s.msg}</span>;
  if (s.kind === "ok") return <span role="status" className="text-[12px] text-success">Saved</span>;
  return null;
}

/** Collection as one status strip: state, history window (Save only once changed), pause. */
function Collection({ orgId, project, paused, onChange }: { orgId: string; project: Project; paused: boolean; onChange: () => void }) {
  const [days, setDays] = useState(String(project.backfillDays));
  const toggle = useSave();
  const save = useSave();
  const n = Number(days);
  const changed = n !== project.backfillDays;
  const valid = n >= 1 && n <= 30;
  return (
    <div className="px-5 py-4 text-[13px]">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <p className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${paused ? "bg-amber" : "bg-success"}`} />
          <span className="text-fg-2">{paused ? "Paused" : "Collecting"}</span>
          <span className="text-[12px] text-fg-4">
            {paused ? "No new GDELT files are fetched; stored headlines stay." : "A new 15-minute GDELT file is fetched as it is published."}
          </span>
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="backfill-days" className="text-[12px] text-fg-3">
            History
          </label>
          <input
            id="backfill-days"
            inputMode="numeric"
            aria-describedby="backfill-help"
            value={days}
            onChange={(e) => setDays(e.target.value.replace(/\D/g, ""))}
            className={`${field} !h-8 !w-14 text-center`}
          />
          <span className="text-[12px] text-fg-3">days</span>
          {changed && (
            <button
              type="button"
              className={small}
              disabled={save.state.kind === "saving" || !valid}
              onClick={async () => {
                if (await save.run(() => api(`${projectsPath(orgId)}/${project.id}`, { method: "PATCH", body: { backfillDays: n } }))) {
                  refreshProjects();
                  onChange();
                }
              }}
            >
              Save
            </button>
          )}
          <Status s={save.state} />
          <button
            type="button"
            className={`${small} ml-2 gap-2 border-transparent text-fg-3 hover:text-fg`}
            disabled={toggle.state.kind === "saving"}
            onClick={async () => {
              if (await toggle.run(() => setCollecting(orgId, project.id, paused))) onChange();
            }}
          >
            {paused ? <Play size={13} strokeWidth={1.75} /> : <Pause size={13} strokeWidth={1.75} />}
            {paused ? "Resume" : "Pause"}
          </button>
          <Status s={toggle.state} />
        </div>
      </div>
      {changed && (
        <p id="backfill-help" className={`mt-2 text-right text-[12px] ${valid ? "text-fg-4" : "text-danger"}`}>
          {valid ? "A bigger window starts filling the extra days right away." : "Choose 1 to 30 days."}
        </p>
      )}
    </div>
  );
}

/** Prose that clamps past ~8 lines with a "Show full" toggle. */
function Prose({ text }: { text: string }) {
  const [full, setFull] = useState(false);
  const long = text.length > 600;
  return (
    <div>
      <p className={`whitespace-pre-line text-[14px] leading-relaxed text-fg ${long && !full ? "line-clamp-8" : ""}`}>{text}</p>
      {long && (
        <button type="button" onClick={() => setFull((f) => !f)} className="mt-1 text-[12px] text-fg-3 hover:text-fg">
          {full ? "Show less" : "Show full definition"}
        </button>
      )}
    </div>
  );
}

const grow = `${field} resize-none [field-sizing:content] min-h-[5.5rem] max-h-[60vh] overflow-y-auto leading-relaxed`;

/** The classifier definition: read as prose by default; Edit (or a model draft) turns it into fields. */
function DomainForm({ orgId, project, domain, loaded, onSaved }: { orgId: string; project: Project; domain: Domain | undefined; loaded: boolean; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [drafted, setDrafted] = useState(false);
  const [name, setName] = useState(domain?.domain ?? "");
  const [inc, setInc] = useState(domain?.incidentDef ?? "");
  const [com, setCom] = useState(domain?.commentaryDef ?? "");
  const save = useSave();
  const draft = useSave();
  const path = `${projectsPath(orgId)}/${project.id}`;
  const next = (domain?.version ?? 0) + 1;
  const reset = () => {
    setName(domain?.domain ?? "");
    setInc(domain?.incidentDef ?? "");
    setCom(domain?.commentaryDef ?? "");
    setDrafted(false);
    setEditing(false);
  };
  const askDraft = async () => {
    const r = await api<{ domain: string; incidentDef: string; commentaryDef: string }>(`${path}/domain/draft`, { method: "POST" });
    if (r.data) {
      setName(r.data.domain);
      setInc(r.data.incidentDef);
      setCom(r.data.commentaryDef);
      setDrafted(true);
      setEditing(true);
    }
    await draft.run(async () => ({ error: r.error }));
  };
  const draftBtn = (
    <button
      type="button"
      className={small}
      disabled={draft.state.kind === "saving"}
      title="Asks the model for a draft from the project’s name and topics; nothing is saved until you save"
      onClick={askDraft}
    >
      {draft.state.kind === "saving" ? "Drafting…" : "Draft with the model"}
    </button>
  );
  const status = domain ? (
    <span>
      Version {domain.version} · {domain.staleLabels ? `${domain.staleLabels.toLocaleString("en-GB")} headlines labeled under an older version` : "all labels current"}
    </span>
  ) : null;

  if (!loaded)
    return (
      <Section title="Incident definition">
        <p className="text-[12px] text-fg-4">Loading…</p>
      </Section>
    );

  if (!editing && !domain)
    return (
      <Section title="Incident definition">
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-line px-4 py-4">
          <p className="text-[13px] text-fg-3">No definition yet, so headlines are not classified.</p>
          {draftBtn}
          <button type="button" className={small} onClick={() => setEditing(true)}>
            Write one
          </button>
          <Status s={draft.state} />
        </div>
      </Section>
    );

  if (!editing)
    return (
      <Section
        title="Incident definition"
        aside={
          <>
            {status}
            <button type="button" className={small} onClick={() => setEditing(true)}>
              Edit
            </button>
            {draftBtn}
            <Status s={save.state.kind !== "idle" ? save.state : draft.state} />
          </>
        }
      >
        <p className="mb-4 flex items-baseline gap-3 text-[14px]">
          <span className="text-[12px] text-fg-4">Domain</span>
          <span className="text-fg">{domain!.domain}</span>
        </p>
        <div className="grid gap-x-8 gap-y-5 md:grid-cols-2 md:divide-x md:divide-line/60">
          <div>
            <p className="mb-1.5 text-[12px] text-fg-4">An incident is</p>
            <Prose text={domain!.incidentDef} />
          </div>
          <div className="md:pl-8">
            <p className="mb-1.5 text-[12px] text-fg-4">Commentary is</p>
            <Prose text={domain!.commentaryDef} />
          </div>
        </div>
      </Section>
    );

  return (
    <Section title="Incident definition" aside={drafted ? <span className="rounded-md border border-line px-2 py-0.5 text-fg-3">Drafted by the model · review before saving</span> : status}>
      <p className="mb-4 rounded-lg border border-line bg-surface-3 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-fg-2">
        Saving creates <span className="text-fg">version {next}</span>. New headlines are labeled with v{next}.
        {domain ? ` Existing labels stay as they were under v${domain.version}.` : ""}
      </p>
      <div className="space-y-4 text-[13px]">
        <div>
          <label htmlFor="dom-name" className="mb-1.5 block text-[12px] text-fg-4">
            Domain
          </label>
          <input id="dom-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. geopolitics" className={`${field} !h-9 max-w-sm`} />
        </div>
        <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
          <div>
            <label htmlFor="dom-inc" className="mb-1.5 block text-[12px] text-fg-4">
              An incident is
            </label>
            <textarea id="dom-inc" value={inc} onChange={(e) => setInc(e.target.value)} className={grow} />
          </div>
          <div>
            <label htmlFor="dom-com" className="mb-1.5 block text-[12px] text-fg-4">
              Commentary is
            </label>
            <textarea id="dom-com" value={com} onChange={(e) => setCom(e.target.value)} className={grow} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={`${small} border-transparent bg-solid text-solid-fg hover:opacity-90`}
            disabled={save.state.kind === "saving" || !name.trim() || !inc.trim() || !com.trim() || (domain?.domain === name && domain.incidentDef === inc && domain.commentaryDef === com)}
            onClick={async () => {
              if (await save.run(() => api(`${path}/domain`, { method: "PUT", body: { domain: name, incidentDef: inc, commentaryDef: com } }))) onSaved();
            }}
          >
            {save.state.kind === "saving" ? "Saving…" : `Save as version ${next}`}
          </button>
          <button type="button" className={small} onClick={reset}>
            Cancel
          </button>
          {draftBtn}
          <Status s={save.state.kind !== "idle" ? save.state : draft.state} />
        </div>
      </div>
    </Section>
  );
}

const TOPICS_SHOWN = 6;
const CHIPS_SHOWN = 6;

/** The project's semantic buckets as read-only cards: name, description, keyword chips. */
/** One bucket as GET :id/buckets returns it (read-only here). */
type Topic = { id: string; name: string; description: string | null; keywords: string[] };

function Topics({ topics, loaded }: { topics: Topic[]; loaded: boolean }) {
  const [all, setAll] = useState(false);
  const shown = all ? topics : topics.slice(0, TOPICS_SHOWN);
  return (
    <Section
      title={
        <>
          Topics{loaded && topics.length > 0 && <span className="ml-2 text-fg-3">{topics.length}</span>}
        </>
      }
      aside={<span>Read-only · defined at project setup</span>}
    >
      {!loaded ? (
        <p className="text-[12px] text-fg-4">Loading…</p>
      ) : !topics.length ? (
        <p className="text-[13px] text-fg-4">No topics yet. Topics are set when the project is created.</p>
      ) : (
        <>
          <ul className={`grid gap-3 ${topics.length === 1 ? "md:max-w-[66%]" : "grid-cols-[repeat(auto-fill,minmax(280px,1fr))]"}`}>
            {shown.map((b) => (
              <TopicCard key={b.name} b={b} />
            ))}
          </ul>
          {topics.length > TOPICS_SHOWN && (
            <button type="button" onClick={() => setAll((a) => !a)} className="mt-3 text-[12px] text-fg-3 hover:text-fg">
              {all ? "Show fewer" : `Show all ${topics.length} topics`}
            </button>
          )}
        </>
      )}
    </Section>
  );
}

function TopicCard({ b }: { b: Topic }) {
  const [more, setMore] = useState(false);
  const [chips, setChips] = useState(false);
  const kws = b.keywords ?? [];
  const shown = chips ? kws : kws.slice(0, CHIPS_SHOWN);
  return (
    <li className="flex min-w-0 flex-col rounded-lg border border-line bg-sunk px-4 py-3.5">
      <p className="text-[14px] font-medium leading-snug text-fg">{b.name}</p>
      {b.description && (
        <div className="mt-1.5">
          <p className={`text-[13px] leading-relaxed text-fg-2 ${more ? "" : "line-clamp-3"}`}>{b.description}</p>
          {b.description.length > 160 && (
            <button type="button" onClick={() => setMore((m) => !m)} className="mt-0.5 text-[12px] text-fg-4 hover:text-fg">
              {more ? "less" : "more"}
            </button>
          )}
        </div>
      )}
      {!!kws.length && (
        <ul aria-label="Keywords" className="mt-3 flex flex-wrap gap-1.5">
          {shown.map((k) => (
            <li key={k} className="rounded-md border border-line bg-surface-3 px-2 py-0.5 text-[12px] leading-snug text-fg-2">
              {k}
            </li>
          ))}
          {kws.length > CHIPS_SHOWN && (
            <li>
              <button type="button" onClick={() => setChips((c) => !c)} className="rounded-md px-2 py-0.5 text-[12px] leading-snug text-fg-4 hover:text-fg">
                {chips ? "fewer" : `+${kws.length - CHIPS_SHOWN} more`}
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
  );
}

function Coverage({
  orgId,
  project,
  config,
  zones,
  markets,
  onSaved,
}: {
  orgId: string;
  project: Project;
  config: Config | undefined;
  zones: Zones;
  markets: Markets;
  onSaved: () => void;
}) {
  const [edit, setEdit] = useState(false);
  if (config === undefined) return <p className="text-[12px] text-fg-4">Loading…</p>;
  if (config === null) return <p className="text-[12px] text-fg-4">No config saved yet.</p>;
  const zs = Object.entries(zones.zones ?? {});
  const bs = Object.entries(markets.buckets ?? {});
  return (
    <div className="space-y-3 text-[13px]">
      <ul className="divide-y divide-line/60 overflow-hidden rounded-lg border border-line bg-sunk">
        {zs.map(([k, z]) => (
          <li key={k} className="px-3 py-2">
            <p className="text-fg-2">
              {k.replace(/_/g, " ")}
              {z.circle && <span className="text-fg-4"> · {z.circle.radius_km} km radius</span>}
            </p>
            {!!z.names?.length && <p className="mt-0.5 text-[12px] leading-snug text-fg-4">{z.names.join(", ")}</p>}
          </li>
        ))}
        {bs.map(([k, b]) => (
          <li key={k} className="px-3 py-2">
            <p className="text-fg-2">
              {k.replace(/_/g, " ")} <span className="text-fg-4">· keyword bucket</span>
            </p>
            <p className="mt-0.5 text-[12px] text-fg-4">
              {b.themes?.length ?? 0} themes · {b.keywords?.length ?? 0} keywords · {b.orgs?.length ?? 0} organisations
            </p>
          </li>
        ))}
        {!zs.length && !bs.length && <li className="px-3 py-2 text-fg-4">Empty config.</li>}
      </ul>
      {!!zones.prefilter_country_codes?.length && <p className="text-[12px] text-fg-4">Country prefilter: {zones.prefilter_country_codes.join(", ")}</p>}
      <p className="text-[12px] text-fg-4">Config version {config.version}.</p>
      {edit ? (
        <JsonEditor orgId={orgId} project={project} config={config} onDone={() => { setEdit(false); onSaved(); }} onCancel={() => setEdit(false)} />
      ) : (
        <button type="button" className={outlined.replace("h-[34px]", "h-8") + " !text-[12.5px]"} onClick={() => setEdit(true)}>
          Edit as JSON
        </button>
      )}
    </div>
  );
}

function JsonEditor({ orgId, project, config, onDone, onCancel }: { orgId: string; project: Project; config: NonNullable<Config>; onDone: () => void; onCancel: () => void }) {
  const [zones, setZones] = useState(JSON.stringify(config.zones, null, 2));
  const [markets, setMarkets] = useState(JSON.stringify(config.markets, null, 2));
  const save = useSave();
  return (
    <div className="space-y-2">
      <label htmlFor="cfg-zones" className="block text-fg-3">
        Zones
      </label>
      <textarea id="cfg-zones" rows={8} spellCheck={false} value={zones} onChange={(e) => setZones(e.target.value)} className={`${field} resize-y font-mono text-[11.5px]`} />
      <label htmlFor="cfg-markets" className="block text-fg-3">
        Keyword buckets
      </label>
      <textarea id="cfg-markets" rows={8} spellCheck={false} value={markets} onChange={(e) => setMarkets(e.target.value)} className={`${field} resize-y font-mono text-[11.5px]`} />
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={small}
          disabled={save.state.kind === "saving"}
          onClick={async () => {
            let z: unknown;
            let m: unknown;
            try {
              z = JSON.parse(zones);
              m = JSON.parse(markets);
            } catch {
              await save.run(async () => ({ error: { message: "That is not valid JSON." } }));
              return;
            }
            if (await save.run(() => api(`${projectsPath(orgId)}/${project.id}/config`, { method: "PUT", body: { zones: z, markets: m } }))) onDone();
          }}
        >
          Save new version
        </button>
        <button type="button" className={small} onClick={onCancel}>
          Cancel
        </button>
        <Status s={save.state} />
      </div>
      <p className="text-[12px] text-fg-4">Old headlines stay; new files use the new rules.</p>
    </div>
  );
}
