"use client";

import dynamic from "next/dynamic";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowLeft,
  Calendar,
  ChevronDown,
  Copy,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AppShell } from "@/components/app-shell";
import { Loading } from "@/components/intel";
import { ChipInput } from "@/components/chip-input";
import { Popover } from "@/components/popover";
import { ThemePicker } from "@/components/theme-picker";
import { GuidePanel } from "@/components/guide-panel";
import { api, authClient } from "@/lib/auth-client";
import {
  BUCKET_TEMPLATES,
  fromDraft,
  missing,
  nextColor,
  toDraft,
  uid,
  type Bucket,
  type EditorState,
  type Zone,
} from "@/lib/editor";
import { coverage, fmtCountries } from "@/lib/geo";
import { projectsPath, refreshProjects, type Project } from "@/lib/projects";

// Leaflet needs the browser.
const ZoneMap = dynamic(
  () => import("@/components/zone-map").then((m) => m.ZoneMap),
  {
    ssr: false,
    loading: () => <div className="h-full w-full bg-surface" />,
  },
);

export function SetupPage() {
  const { id } = useParams<{ id: string }>();
  return <AppShell bleed>{() => <SetupEditor id={id} />}</AppShell>;
}

type Save = "saving" | "saved" | "error";
const label = "font-mono text-[10.5px] tracking-[0.08em] uppercase text-fg-4";

function SetupEditor({ id }: { id: string }) {
  const router = useRouter();
  const { data: org } = authClient.useActiveOrganization();
  const orgId = org?.id;
  const [loaded, setLoaded] = useState<{
    name: string;
    description: string;
    state: EditorState;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!orgId) return;
    let live = true;
    void api<Project>(`${projectsPath(orgId)}/${id}`).then(
      ({ data, error }) => {
        if (!live) return;
        if (error || !data)
          return setError(error?.message ?? "Project not found.");
        if (data.launchedAt) return router.replace(`/projects/${id}?setup=launched`);
        setLoaded({
          name: data.name,
          description: data.description ?? "",
          state: fromDraft(data.draft),
        });
      },
    );
    return () => {
      live = false;
    };
  }, [orgId, id, router]);

  if (error) return <p className="p-10 text-[14px] text-fg-3">{error}</p>;
  if (!orgId || !loaded)
    return (
      <div className="px-6">
        <Loading what="Opening the editor" />
      </div>
    );
  return <Editor key={id} orgId={orgId} id={id} initial={loaded} />;
}

// Layout: top bar (name, status, backfill, Launch) · outline on the left · map with a zone inspector.
function Editor({
  orgId,
  id,
  initial,
}: {
  orgId: string;
  id: string;
  initial: { name: string; description: string; state: EditorState };
}) {
  const router = useRouter();
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description);
  const [s, setS] = useState(initial.state);
  const [hovered, setHovered] = useState<string | null>(null);
  const [zoneSel, setZoneSel] = useState<string | null>(null);
  const [bucketSel, setBucketSel] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ id: string; n: number } | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [save, setSave] = useState<Save>("saved");
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [suggest, setSuggest] = useState<Record<string, string[]>>({});
  const [checking, setChecking] = useState<Record<string, boolean>>({});
  const [panel, setPanel] = useState<"guide" | "outline">(
    initial.state.zones.length || initial.state.buckets.length ? "outline" : "guide",
  );

  const patchZone = useCallback(
    (zid: string, p: Partial<Zone>) =>
      setS((st) => ({
        ...st,
        zones: st.zones.map((z) => (z.id === zid ? { ...z, ...p } : z)),
      })),
    [],
  );
  const patchBucket = (bid: string, p: Partial<Bucket>) =>
    setS((st) => ({
      ...st,
      buckets: st.buckets.map((b) => (b.id === bid ? { ...b, ...p } : b)),
    }));

  const selectZone = (zid: string | null, pan = false) => {
    setZoneSel(zid);
    if (zid) setBucketSel(null);
    if (zid && pan) setFocus((f) => ({ id: zid, n: (f?.n ?? 0) + 1 }));
  };

  // ---- Autosave (debounced). Skips the first render: nothing changed yet.
  const body = useCallback(
    () => ({
      name: name.trim() || "Untitled project",
      description: description.trim() || null,
      draft: toDraft(s),
    }),
    [name, description, s],
  );
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = setTimeout(() => {
      setSave("saving");
      void api(`${projectsPath(orgId)}/${id}/draft`, {
        method: "PUT",
        body: body(),
      }).then(({ error }) => {
        setSave(error ? "error" : "saved");
        if (!error) refreshProjects();
      });
    }, 700);
    return () => clearTimeout(t);
  }, [body, orgId, id]);

  // ---- What each circle covers: countries (kept in the config) and nearby places (suggestions).
  const looked = useRef(new Map<string, string>());
  const geo = (z: Zone) =>
    `${z.lat.toFixed(3)},${z.lon.toFixed(3)},${z.radiusKm}`;
  const geoKey = s.zones.map((z) => `${z.id}:${geo(z)}`).join("|");
  useEffect(() => {
    const todo = s.zones.filter((z) => looked.current.get(z.id) !== geo(z));
    if (!todo.length) return;
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      for (const z of todo) {
        setChecking((c) => ({ ...c, [z.id]: true }));
        try {
          const c = await coverage(z.lat, z.lon, z.radiusKm, ctl.signal);
          looked.current.set(z.id, geo(z));
          patchZone(z.id, { countries: c.countries });
          setSuggest((m) => ({ ...m, [z.id]: c.places }));
        } catch {
          if (ctl.signal.aborted) return;
        } finally {
          setChecking((c) => ({ ...c, [z.id]: false }));
        }
      }
    }, 900);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
    // geoKey captures exactly the geometry that matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [geoKey, patchZone]);

  function addZone(z: {
    lat: number;
    lon: number;
    radiusKm: number;
    name?: string;
  }) {
    const zid = uid();
    setS((st) => ({
      ...st,
      zones: [
        ...st.zones,
        {
          id: zid,
          label: z.name ?? `Zone ${st.zones.length + 1}`,
          lat: z.lat,
          lon: z.lon,
          radiusKm: z.radiusKm,
          names: z.name ? [z.name] : [],
          color: nextColor(st.zones),
          countries: [],
        },
      ],
    }));
    selectZone(zid);
  }

  function addBucket(b?: {
    name: string;
    themes: string[];
    keywords: string[];
  }) {
    const bid = uid();
    setS((st) => ({
      ...st,
      buckets: [
        ...st.buckets,
        {
          id: bid,
          name: b?.name ?? `Signal ${st.buckets.length + 1}`,
          themes: b?.themes ?? [],
          keywords: b?.keywords ?? [],
        },
      ],
    }));
    setBucketSel(bid);
    setZoneSel(null);
  }

  async function launch() {
    setLaunching(true);
    setLaunchError(null);
    const saved = await api(`${projectsPath(orgId)}/${id}/draft`, {
      method: "PUT",
      body: body(),
    });
    const res = saved.error
      ? saved
      : await api<Project>(`${projectsPath(orgId)}/${id}/launch`, {
          method: "POST",
        });
    setLaunching(false);
    if (res.error) return setLaunchError(res.error.message);
    refreshProjects();
    router.push(`/projects/${id}`);
  }

  // Escape closes whatever is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || drawing) return;
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea")) return;
      setZoneSel(null);
      setBucketSel(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [drawing]);

  const todo = missing(name, s);
  const zone = s.zones.find((z) => z.id === zoneSel) ?? null;
  const bucket = s.buckets.find((b) => b.id === bucketSel) ?? null;

  return (
    <div className="flex h-full flex-col">
      {/* ---------- Top bar ---------- */}
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-line/60 bg-surface px-4">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Untitled project"
          aria-label="Project name"
          size={Math.max(12, name.length + 1)}
          className="min-w-0 border-b border-transparent bg-transparent text-[15px] text-fg outline-none placeholder:text-fg-4 hover:border-line focus:border-line-strong"
        />
        <span className="shrink-0 rounded-md border border-line px-1.5 py-0.5 font-mono text-[10.5px] tracking-[0.06em] text-fg-4 uppercase">
          Draft ·{" "}
          {save === "saving" ? (
            "saving"
          ) : save === "error" ? (
            <span className="text-danger">not saved</span>
          ) : (
            "saved"
          )}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {launchError ? (
            <span
              className="hidden max-w-[320px] truncate text-[12px] text-danger sm:inline"
              title={launchError}
            >
              {launchError}
            </span>
          ) : (
            todo.length > 0 && (
              <span className="hidden text-[12px] text-fg-4 sm:inline">
                Needs {todo.join(", ")}
              </span>
            )
          )}
          <BackfillMenu
            days={s.backfillDays}
            onChange={(d) => setS((st) => ({ ...st, backfillDays: d }))}
          />
          <button
            type="button"
            disabled={!!todo.length || launching}
            onClick={() => void launch()}
            title={
              todo.length
                ? `Needs ${todo.join(", ")}`
                : "Save and start fetching news"
            }
            className="inline-flex h-8 items-center rounded-lg bg-solid px-3.5 text-[13px] font-medium text-solid-fg transition-colors hover:bg-white disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-solid"
          >
            {launching ? "Launching…" : "Launch"}
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* ---------- Outline ---------- */}
        <aside className="order-2 flex min-h-0 flex-1 flex-col border-line bg-surface lg:order-1 lg:w-[360px] lg:flex-none lg:border-r lg:border-line/60">
          <div role="tablist" aria-label="Left panel" className="flex h-10 shrink-0 gap-5 border-b border-line/60 px-4">
            {(["guide", "outline"] as const).map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={panel === t}
                onClick={() => setPanel(t)}
                className={`-mb-px border-b text-[13px] transition-colors ${
                  panel === t ? "border-fg text-fg" : "border-transparent text-fg-3 hover:text-fg"
                }`}
              >
                {t === "guide" ? "Guide" : "Outline"}
              </button>
            ))}
          </div>
          <GuidePanel
            hidden={panel !== "guide"}
            projectId={id}
            orgId={orgId}
              name={name}
              description={description}
              state={s}
              onApply={(n) => {
                setName(n.name);
                setDescription(n.description);
                const added = n.state.zones.find((z) => !s.zones.some((o) => o.id === z.id));
                setS(n.state);
                if (added) setFocus((f) => ({ id: added.id, n: (f?.n ?? 0) + 1 }));
              }}
            />
          {panel !== "outline" ? null : bucket ? (
            <BucketDetail
              b={bucket}
              onBack={() => setBucketSel(null)}
              onChange={(p) => patchBucket(bucket.id, p)}
              onDuplicate={() =>
                addBucket({ ...bucket, name: `${bucket.name} copy` })
              }
              onRemove={() => {
                setS((st) => ({
                  ...st,
                  buckets: st.buckets.filter((x) => x.id !== bucket.id),
                }));
                setBucketSel(null);
              }}
            />
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto py-3">
              <Group
                title="Zones"
                count={s.zones.length}
                onAdd={() => setDrawing(true)}
                addLabel="Draw a zone on the map"
              >
                {!s.zones.length && (
                  <Empty>
                    Search a place on the map, or press + and drag out a circle.
                  </Empty>
                )}
                {s.zones.map((z) => (
                  <Row
                    key={z.id}
                    active={zoneSel === z.id}
                    onClick={() =>
                      selectZone(zoneSel === z.id ? null : z.id, true)
                    }
                    onHover={(on) => setHovered(on ? z.id : null)}
                    warn={!z.names.length}
                  >
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ background: z.color }}
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1 truncate text-fg">
                      {z.label || "Untitled zone"}
                    </span>
                    <span className="shrink-0 text-fg-4 tabular-nums">
                      {z.radiusKm} km
                    </span>
                    <span className="w-[72px] shrink-0 truncate text-right font-mono text-[11px] text-fg-3">
                      {checking[z.id] ? "…" : z.countries.join(" ") || "sea"}
                    </span>
                  </Row>
                ))}
              </Group>

              <Group
                title="Signals"
                count={s.buckets.length}
                onAdd={() => addBucket()}
                addLabel="Add a signal"
                extra={
                  <Popover
                    label="Signal templates"
                    trigger={({ toggle, open }) => (
                      <button
                        type="button"
                        onClick={toggle}
                        aria-expanded={open}
                        className="inline-flex h-6 items-center gap-0.5 px-1 text-[11px] text-fg-4 hover:text-fg"
                      >
                        Templates <ChevronDown size={11} aria-hidden />
                      </button>
                    )}
                  >
                    {(close) => (
                      <div className="py-1">
                        {BUCKET_TEMPLATES.map((t) => (
                          <button
                            key={t.name}
                            type="button"
                            onClick={() => {
                              close();
                              addBucket(t);
                            }}
                            className="block w-full rounded-md px-2.5 py-1.5 text-left text-[13px] text-fg hover:bg-surface-3"
                          >
                            {t.name}
                            <span className="block text-[11px] text-fg-4">
                              {t.themes.length} themes · {t.keywords.length}{" "}
                              keywords
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </Popover>
                }
              >
                {!s.buckets.length && (
                  <Empty>
                    What should count as news? Add a signal, or pick a template.
                  </Empty>
                )}
                {s.buckets.map((b) => (
                  <Row
                    key={b.id}
                    onClick={() => {
                      setBucketSel(b.id);
                      setZoneSel(null);
                    }}
                    warn={!b.themes.length && !b.keywords.length}
                  >
                    <span className="min-w-0 flex-1 truncate text-fg">
                      {b.name || "Untitled signal"}
                    </span>
                    <span className="shrink-0 text-fg-4">
                      {b.themes.length} theme{b.themes.length === 1 ? "" : "s"}{" "}
                      · {b.keywords.length} kw
                    </span>
                  </Row>
                ))}
              </Group>

              <Group title="Notes">
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="What is this project watching? (optional)"
                  rows={2}
                  className="mx-4 w-[calc(100%-32px)] resize-none rounded-lg border border-transparent bg-transparent px-0 text-[13px] text-fg-2 outline-none placeholder:text-fg-4 focus:border-line focus:px-2 focus:py-1"
                />
              </Group>
            </div>
          )}
          <footer className="shrink-0 border-t border-line/60 px-4 py-2.5 text-[12px] text-fg-4">
            {s.zones.length} zone{s.zones.length === 1 ? "" : "s"} ·{" "}
            {s.buckets.length} signal{s.buckets.length === 1 ? "" : "s"} ·{" "}
            {s.backfillDays}d backfill
          </footer>
        </aside>

        {/* ---------- Map + zone inspector ---------- */}
        <div className="order-1 h-[45vh] shrink-0 lg:order-2 lg:h-auto lg:flex-1">
          <ZoneMap
            zones={s.zones}
            hovered={hovered}
            selected={zoneSel}
            focus={focus}
            drawing={drawing}
            onDrawing={setDrawing}
            onHover={setHovered}
            onSelect={(zid) => selectZone(zid)}
            onAdd={addZone}
            onChange={patchZone}
            inspector={
              zone && (
                <ZoneInspector
                  z={zone}
                  checking={!!checking[zone.id]}
                  suggestions={(suggest[zone.id] ?? []).filter(
                    (n) =>
                      !zone.names.some(
                        (x) => x.toLowerCase() === n.toLowerCase(),
                      ),
                  )}
                  onChange={(p) => patchZone(zone.id, p)}
                  onClose={() => setZoneSel(null)}
                  onRemove={() => {
                    setS((st) => ({
                      ...st,
                      zones: st.zones.filter((x) => x.id !== zone.id),
                    }));
                    setZoneSel(null);
                  }}
                />
              )
            }
          />
        </div>
      </div>
    </div>
  );
}

// ---------- Outline pieces ----------

function Group({
  title,
  count,
  onAdd,
  addLabel,
  extra,
  children,
}: {
  title: string;
  count?: number;
  onAdd?: () => void;
  addLabel?: string;
  extra?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="mb-4">
      <div className="flex h-8 items-center gap-1 px-4">
        <span className={label}>
          {title}
          {count !== undefined && (
            <span className="ml-1.5 text-fg-4/70">{count}</span>
          )}
        </span>
        <span className="ml-auto flex items-center gap-0.5">
          {extra}
          {onAdd && (
            <button
              type="button"
              onClick={onAdd}
              aria-label={addLabel}
              title={addLabel}
              className="grid h-6 w-6 place-items-center rounded-md text-fg-3 hover:bg-surface-3 hover:text-fg"
            >
              <Plus size={14} strokeWidth={1.75} />
            </button>
          )}
        </span>
      </div>
      {children}
    </section>
  );
}

function Row({
  children,
  active,
  warn,
  onClick,
  onHover,
}: {
  children: ReactNode;
  active?: boolean;
  warn?: boolean;
  onClick: () => void;
  onHover?: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      onMouseEnter={() => onHover?.(true)}
      onMouseLeave={() => onHover?.(false)}
      aria-pressed={active}
      className={`relative flex h-8 w-full items-center gap-2.5 px-4 text-left text-[13px] transition-colors ${
        active ? "bg-surface-3" : "hover:bg-surface-2"
      }`}
    >
      {active && (
        <span aria-hidden className="absolute inset-y-1 left-0 w-0.5 bg-fg" />
      )}
      {children}
      {warn && (
        <span
          title="Not finished"
          aria-label="Not finished"
          className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber"
        />
      )}
    </button>
  );
}

const Empty = ({ children }: { children: ReactNode }) => (
  <p className="px-4 py-1 text-[12px] leading-relaxed text-fg-4">{children}</p>
);

const fmtDay = (d: Date) =>
  d.toLocaleDateString(undefined, { month: "short", day: "numeric" });

function BackfillMenu({
  days,
  onChange,
}: {
  days: number;
  onChange: (d: number) => void;
}) {
  const today = new Date();
  const from = new Date(today.getTime() - days * 86400e3);
  return (
    <Popover
      label="Backfill"
      align="right"
      trigger={({ toggle, open }) => (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line px-2.5 text-[13px] text-fg-2 transition-colors hover:border-line-strong hover:text-fg"
        >
          <Calendar size={13} strokeWidth={1.5} aria-hidden />
          {days}d backfill
          <ChevronDown size={12} aria-hidden className="text-fg-4" />
        </button>
      )}
    >
      {() => (
        <div className="w-[260px] p-3">
          <p className={label}>News history to fetch</p>
          <p className="mt-2 text-[14px] text-fg">
            {fmtDay(from)} – {fmtDay(today)}
          </p>
          <input
            type="range"
            min={1}
            max={30}
            value={days}
            onChange={(e) => onChange(Number(e.target.value))}
            aria-label="Backfill days"
            className="mt-3 w-full accent-[var(--fg)]"
          />
          <div className="mt-2 grid grid-cols-4 gap-1">
            {[1, 7, 14, 30].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => onChange(d)}
                className={`rounded-lg border py-1 text-[12px] ${d === days ? "border-line-strong bg-surface-3 text-fg" : "border-line text-fg-3 hover:text-fg"}`}
              >
                {d}d
              </button>
            ))}
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-fg-4">
            Newest news shows up first; older days fill in behind.
          </p>
        </div>
      )}
    </Popover>
  );
}

// ---------- Zone inspector (floats on the map) ----------

function ZoneInspector({
  z,
  checking,
  suggestions,
  onChange,
  onClose,
  onRemove,
}: {
  z: Zone;
  checking: boolean;
  suggestions: string[];
  onChange: (p: Partial<Zone>) => void;
  onClose: () => void;
  onRemove: () => void;
}) {
  const [coords, setCoords] = useState(false);
  return (
    <div className="pointer-events-auto max-h-full overflow-y-auto rounded-lg border border-line bg-surface-4/95 backdrop-blur-sm">
      <div className="flex items-center gap-2 border-b border-line/60 px-3 py-2">
        <span
          className="h-2.5 w-2.5 shrink-0 rounded-full"
          style={{ background: z.color }}
          aria-hidden
        />
        <input
          value={z.label}
          onChange={(e) => onChange({ label: e.target.value })}
          aria-label="Zone name"
          placeholder="Zone name"
          className="min-w-0 flex-1 bg-transparent text-[14px] text-fg outline-none placeholder:text-fg-4"
        />
        <button
          type="button"
          onClick={onRemove}
          aria-label="Delete zone"
          title="Delete zone"
          className="text-fg-4 hover:text-danger"
        >
          <Trash2 size={14} strokeWidth={1.5} />
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          title="Close (Esc)"
          className="text-fg-4 hover:text-fg"
        >
          <X size={15} strokeWidth={1.5} />
        </button>
      </div>

      <div className="space-y-3 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className={label}>Radius</span>
          <label className="flex items-center gap-1 text-[12px] text-fg-4">
            <input
              type="number"
              min={5}
              max={2000}
              value={z.radiusKm}
              onChange={(e) =>
                onChange({
                  radiusKm: Math.max(
                    5,
                    Math.min(2000, Number(e.target.value) || 5),
                  ),
                })
              }
              aria-label="Radius in km"
              className="w-16 rounded-md border border-line bg-surface-3 px-1.5 py-0.5 text-right text-[12px] text-fg tabular-nums outline-none focus:border-line-strong"
            />
            km
          </label>
        </div>

        <div>
          <p className={`${label} mb-1.5`}>Place names</p>
          <ChipInput
            value={z.names}
            onChange={(names) => onChange({ names })}
            placeholder="Type a name, press Enter"
          />
          {checking && !suggestions.length && (
            <p className="mt-1.5 text-[12px] text-fg-4">
              Finding places nearby…
            </p>
          )}
          {suggestions.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {suggestions.slice(0, 8).map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => onChange({ names: [...z.names, n] })}
                  className="inline-flex items-center gap-1 rounded-md border border-dashed border-line px-1.5 py-0.5 text-[12px] text-fg-3 hover:border-line-strong hover:text-fg"
                >
                  <Plus size={10} strokeWidth={2} aria-hidden />
                  {n}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-line/60 pt-2.5 text-[12px] text-fg-4">
          <span
            className="truncate"
            title="Countries this circle touches (GDELT codes)"
          >
            Covers{" "}
            <span className="font-mono text-fg-2">
              {checking
                ? "checking…"
                : z.countries.length
                  ? fmtCountries(z.countries)
                  : "open sea"}
            </span>
          </span>
          <button
            type="button"
            onClick={() => setCoords((c) => !c)}
            className="shrink-0 hover:text-fg-2"
          >
            {coords ? "Hide" : "Coordinates"}
          </button>
        </div>
        {coords && (
          <div className="grid grid-cols-2 gap-2">
            {(["lat", "lon"] as const).map((k) => (
              <label
                key={k}
                className="flex items-center gap-1.5 text-[12px] text-fg-4"
              >
                {k}
                <input
                  type="number"
                  step="0.01"
                  value={Number(z[k].toFixed(4))}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) onChange({ [k]: v });
                  }}
                  className="w-full rounded-md border border-line bg-surface-3 px-1.5 py-0.5 text-[12px] text-fg outline-none focus:border-line-strong"
                />
              </label>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------- Signal detail (replaces the outline while open) ----------

function BucketDetail({
  b,
  onBack,
  onChange,
  onDuplicate,
  onRemove,
}: {
  b: Bucket;
  onBack: () => void;
  onChange: (p: Partial<Bucket>) => void;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="flex h-11 items-center gap-2 border-b border-line/60 px-2">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to outline"
          title="Back (Esc)"
          className="grid h-7 w-7 place-items-center rounded-md text-fg-3 hover:bg-surface-3 hover:text-fg"
        >
          <ArrowLeft size={15} strokeWidth={1.5} />
        </button>
        <input
          autoFocus={!b.themes.length && !b.keywords.length}
          value={b.name}
          onChange={(e) => onChange({ name: e.target.value })}
          aria-label="Signal name"
          placeholder="Signal name"
          className="min-w-0 flex-1 bg-transparent text-[14px] text-fg outline-none placeholder:text-fg-4"
        />
        <button
          type="button"
          onClick={onDuplicate}
          aria-label="Duplicate signal"
          title="Duplicate"
          className="grid h-7 w-7 place-items-center text-fg-4 hover:text-fg"
        >
          <Copy size={14} strokeWidth={1.5} />
        </button>
        <button
          type="button"
          onClick={onRemove}
          aria-label="Delete signal"
          title="Delete"
          className="grid h-7 w-7 place-items-center text-fg-4 hover:text-danger"
        >
          <Trash2 size={14} strokeWidth={1.5} />
        </button>
      </div>
      <div className="space-y-5 p-4">
        <div>
          <p className={`${label} mb-1.5`}>GDELT themes</p>
          <ThemePicker
            value={b.themes}
            onChange={(themes) => onChange({ themes })}
          />
          <p className="mt-1.5 text-[11px] leading-relaxed text-fg-4">
            An article counts if it has any of these themes. Type a code ending
            in _ to add a whole family.
          </p>
        </div>
        <div>
          <p className={`${label} mb-1.5`}>Keywords</p>
          <ChipInput
            value={b.keywords}
            onChange={(keywords) => onChange({ keywords })}
            placeholder="tanker, attack… Enter or comma"
          />
          <p className="mt-1.5 text-[11px] leading-relaxed text-fg-4">
            …or if it mentions any of these words.
          </p>
        </div>
      </div>
    </div>
  );
}
