"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, Pause, Play } from "lucide-react";
import { api } from "@/lib/auth-client";
import { useIntel, type BackfillProgress } from "@/lib/intel";
import { projectsPath, refreshProjects, setCollecting, type Project, type Spec } from "@/lib/projects";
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

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="min-w-0">
      <h3 className={`${mono} mb-2.5`}>{title}</h3>
      {children}
    </section>
  );
}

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
  const { data: spec } = useIntel<Spec>(open ? orgId : undefined, open ? `/projects/${project.id}/spec` : null);
  const topics = spec?.buckets ?? [];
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
        <div id="project-config" className="grid gap-x-10 gap-y-6 border-t border-line/60 px-5 py-5 lg:grid-cols-3">
          <Block title="Collection">
            <Collection orgId={orgId} project={project} paused={paused} onChange={reloadProgress} />
          </Block>
          <Block title="Incident definition (classifier)">
            <DomainForm key={domain ? domain.version : "none"} orgId={orgId} project={project} domain={domain} loaded={domain !== undefined} onSaved={reloadDomain} />
          </Block>
          {topics.length > 0 || (config && !nZones && !nBuckets) ? (
            <Block title="Topics (what the project collects)">
              <Topics topics={topics} loaded={spec !== undefined} />
            </Block>
          ) : (
            <Block title="Coverage (zones and keyword buckets)">
              <Coverage orgId={orgId} project={project} config={config} zones={zones} markets={markets} onSaved={reloadConfig} />
            </Block>
          )}
        </div>
      )}
    </div>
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

function Collection({ orgId, project, paused, onChange }: { orgId: string; project: Project; paused: boolean; onChange: () => void }) {
  const [days, setDays] = useState(String(project.backfillDays));
  const toggle = useSave();
  const save = useSave();
  return (
    <div className="space-y-4 text-[13px]">
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          className={`${small} gap-2`}
          disabled={toggle.state.kind === "saving"}
          onClick={async () => {
            if (await toggle.run(() => setCollecting(orgId, project.id, paused))) onChange();
          }}
        >
          {paused ? <Play size={13} strokeWidth={1.75} /> : <Pause size={13} strokeWidth={1.75} />}
          {paused ? "Resume collection" : "Pause collection"}
        </button>
        <Status s={toggle.state} />
      </div>
      <p className="text-[12px] leading-relaxed text-fg-4">
        {paused ? "No new GDELT files are fetched; stored headlines stay." : "A new 15-minute GDELT file is fetched as it is published."}
      </p>
      <div>
        <label htmlFor="backfill-days" className="mb-1.5 block text-fg-3">
          History to keep filled (days, 1 to 30)
        </label>
        <div className="flex items-center gap-2">
          <input
            id="backfill-days"
            inputMode="numeric"
            value={days}
            onChange={(e) => setDays(e.target.value.replace(/\D/g, ""))}
            className={`${field} !w-20`}
          />
          <button
            type="button"
            className={small}
            disabled={save.state.kind === "saving" || Number(days) === project.backfillDays || !(Number(days) >= 1 && Number(days) <= 30)}
            onClick={async () => {
              if (await save.run(() => api(`${projectsPath(orgId)}/${project.id}`, { method: "PATCH", body: { backfillDays: Number(days) } }))) {
                refreshProjects();
                onChange();
              }
            }}
          >
            Save
          </button>
          <Status s={save.state} />
        </div>
        <p className="mt-1.5 text-[12px] text-fg-4">A bigger window starts filling the extra days right away.</p>
      </div>
    </div>
  );
}

function DomainForm({ orgId, project, domain, loaded, onSaved }: { orgId: string; project: Project; domain: Domain | undefined; loaded: boolean; onSaved: () => void }) {
  const [name, setName] = useState(domain?.domain ?? "");
  const [inc, setInc] = useState(domain?.incidentDef ?? "");
  const [com, setCom] = useState(domain?.commentaryDef ?? "");
  const save = useSave();
  const draft = useSave();
  const path = `${projectsPath(orgId)}/${project.id}`;
  if (!loaded) return <p className="text-[12px] text-fg-4">Loading…</p>;
  return (
    <div className="space-y-3 text-[13px]">
      <div>
        <label htmlFor="dom-name" className="mb-1 block text-fg-3">
          Domain
        </label>
        <input id="dom-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. geopolitics" className={`${field} !h-9`} />
      </div>
      <div>
        <label htmlFor="dom-inc" className="mb-1 block text-fg-3">
          An incident is
        </label>
        <textarea id="dom-inc" rows={4} value={inc} onChange={(e) => setInc(e.target.value)} className={`${field} resize-y`} />
      </div>
      <div>
        <label htmlFor="dom-com" className="mb-1 block text-fg-3">
          Commentary is
        </label>
        <textarea id="dom-com" rows={4} value={com} onChange={(e) => setCom(e.target.value)} className={`${field} resize-y`} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={small}
          disabled={save.state.kind === "saving" || !name.trim() || !inc.trim() || !com.trim() || (domain?.domain === name && domain.incidentDef === inc && domain.commentaryDef === com)}
          onClick={async () => {
            if (await save.run(() => api(`${path}/domain`, { method: "PUT", body: { domain: name, incidentDef: inc, commentaryDef: com } }))) onSaved();
          }}
        >
          Save new version
        </button>
        <button
          type="button"
          className={small}
          disabled={draft.state.kind === "saving"}
          title="Asks the model for a first draft from the project’s name and config; nothing is saved until you save"
          onClick={async () => {
            const r = await api<{ domain: string; incidentDef: string; commentaryDef: string }>(`${path}/domain/draft`, { method: "POST" });
            if (r.data) {
              setName(r.data.domain);
              setInc(r.data.incidentDef);
              setCom(r.data.commentaryDef);
            }
            await draft.run(async () => ({ error: r.error }));
          }}
        >
          {draft.state.kind === "saving" ? "Drafting…" : "Draft with the model"}
        </button>
        <Status s={save.state.kind !== "idle" ? save.state : draft.state} />
      </div>
      <p className="text-[12px] leading-relaxed text-fg-4">
        {domain ? `Version ${domain.version}. ${domain.staleLabels ? `${domain.staleLabels} headline labels were made under an older version.` : "All labels are current."}` : "No definition yet: headlines are not classified."}{" "}
        New headlines are labeled under the latest version; older labels are kept.
      </p>
    </div>
  );
}

/** The project's semantic buckets: each topic's description and the keywords it searches with. */
function Topics({ topics, loaded }: { topics: Spec["buckets"]; loaded: boolean }) {
  if (!loaded) return <p className="text-[12px] text-fg-4">Loading…</p>;
  if (!topics.length) return <p className="text-[12px] text-fg-4">No topics saved yet.</p>;
  return (
    <ul className="divide-y divide-line/60 overflow-hidden rounded-lg border border-line bg-sunk text-[13px]">
      {topics.map((b) => (
        <li key={b.name} className="px-3 py-2.5">
          <p className="text-fg-2">{b.name}</p>
          {b.description && <p className="mt-0.5 text-[12px] leading-snug text-fg-3">{b.description}</p>}
          {!!b.keywords?.length && <p className="mt-1 text-[12px] leading-snug text-fg-4">Keywords: {b.keywords.join(", ")}</p>}
        </li>
      ))}
    </ul>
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
