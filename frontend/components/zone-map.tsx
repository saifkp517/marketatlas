"use client";

import "leaflet/dist/leaflet.css";
import type * as Leaflet from "leaflet";
import { Plus, Search } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Zone } from "@/lib/editor";
import { offset, searchPlaces, type SearchHit } from "@/lib/geo";

type Layers = { circle: Leaflet.Circle; center: Leaflet.Marker; edge: Leaflet.Marker; label: Leaflet.Tooltip };

// Full-height map. Circles are drawn (click + drag), moved (center handle) and resized (edge handle).
// Leaflet owns the layers; React state only changes when a drag ends, so drags stay smooth.
export function ZoneMap({
  zones,
  hovered,
  selected,
  focus,
  drawing,
  onDrawing,
  inspector,
  onHover,
  onSelect,
  onAdd,
  onChange,
}: {
  zones: Zone[];
  hovered: string | null;
  selected: string | null;
  /** Bump `n` to pan the map onto zone `id`. */
  focus: { id: string; n: number } | null;
  drawing: boolean;
  onDrawing: (on: boolean) => void;
  /** Floating card over the map (the selected zone's editor). */
  inspector?: ReactNode;
  onHover: (id: string | null) => void;
  onSelect: (id: string) => void;
  onAdd: (z: { lat: number; lon: number; radiusKm: number; name?: string }) => void;
  onChange: (id: string, patch: Partial<Zone>) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [L, setL] = useState<typeof Leaflet | null>(null);
  const map = useRef<Leaflet.Map | null>(null);
  const layers = useRef(new Map<string, Layers>());
  const setDrawing = (on: boolean | ((d: boolean) => boolean)) => onDrawing(typeof on === "function" ? on(drawing) : on);
  // Latest callbacks for Leaflet handlers bound once.
  const cb = useRef({ onHover, onSelect, onAdd, onChange, onDrawing });
  useEffect(() => {
    cb.current = { onHover, onSelect, onAdd, onChange, onDrawing };
  });

  // Pan to a zone picked from the list (leaves room for the inspector on the right).
  useEffect(() => {
    const m = map.current;
    const z = focus && zones.find((x) => x.id === focus.id);
    if (!L || !m || !z) return;
    const pts = [0, 90, 180, 270].map((b) => offset(z.lat, z.lon, z.radiusKm, b));
    m.flyToBounds(L.latLngBounds(pts), { paddingTopLeft: [40, 80], paddingBottomRight: [360, 40], maxZoom: 9, duration: 0.6 });
    // Only when asked (focus.n changes), not on every zone edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [L, focus]);

  // Leaflet touches `window` on import, so load it in the browser only.
  useEffect(() => {
    let live = true;
    void import("leaflet").then((mod) => live && setL(mod.default ?? mod));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!L || !box.current || map.current) return;
    const m = L.map(box.current, { zoomControl: false, worldCopyJump: true, attributionControl: true }).setView([25, 50], 4);
    L.control.zoom({ position: "bottomright" }).addTo(m);
    // Stadia: no key on localhost; in production the site's domain is registered in their dashboard.
    L.tileLayer("https://tiles.stadiamaps.com/tiles/alidade_smooth_dark/{z}/{x}/{y}{r}.png", {
      maxZoom: 20,
      attribution:
        '&copy; <a href="https://stadiamaps.com/">Stadia Maps</a> &copy; <a href="https://openmaptiles.org/">OpenMapTiles</a> &copy; <a href="https://www.openstreetmap.org/copyright">OSM</a>',
    }).addTo(m);
    map.current = m;
    // The box changes size when the sidebar folds; Leaflet has to be told.
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(box.current);
    // Circle.getBounds() needs the circle on a map, so build the bounds from edge points.
    const pts = zones.flatMap((z) => [0, 90, 180, 270].map((b) => offset(z.lat, z.lon, z.radiusKm, b)));
    if (pts.length) m.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 8 });
    const layerMap = layers.current;
    return () => {
      ro.disconnect();
      m.remove();
      map.current = null;
      layerMap.clear();
    };
    // Only on first load; later zone changes are synced below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [L]);

  // Sync zones -> Leaflet layers.
  useEffect(() => {
    const m = map.current;
    if (!L || !m) return;
    const seen = new Set<string>();
    for (const z of zones) {
      seen.add(z.id);
      const title = z.names[0] || z.label || "Zone";
      let ly = layers.current.get(z.id);
      if (!ly) ly = addLayers(L, m, z, cb);
      layers.current.set(z.id, ly);
      ly.circle.setLatLng([z.lat, z.lon]).setRadius(z.radiusKm * 1000);
      ly.center.setLatLng([z.lat, z.lon]);
      ly.edge.setLatLng(offset(z.lat, z.lon, z.radiusKm, 90));
      ly.label.setContent(title);
      ly.circle.setStyle({
        color: z.color,
        fillColor: z.color,
        weight: selected === z.id ? 3 : hovered === z.id ? 2.5 : 2,
        fillOpacity: selected === z.id ? 0.28 : hovered === z.id ? 0.22 : 0.16,
      });
    }
    for (const [id, ly] of layers.current)
      if (!seen.has(id)) {
        ly.circle.remove();
        ly.center.remove();
        ly.edge.remove();
        layers.current.delete(id);
      }
  }, [L, zones, hovered, selected]);

  // Draw mode: press to set the center, drag out the radius, release to finish.
  useEffect(() => {
    const m = map.current;
    if (!L || !m || !drawing) return;
    m.dragging.disable();
    m.getContainer().style.cursor = "crosshair";
    let start: Leaflet.LatLng | null = null;
    let ghost: Leaflet.Circle | null = null;
    const down = (e: Leaflet.LeafletMouseEvent) => {
      start = e.latlng;
      ghost = L.circle(start, { radius: 1, color: "#e8e5de", weight: 1.5, dashArray: "4 4", fillOpacity: 0.05 }).addTo(m);
      ghost.bindTooltip("0 km", { permanent: true, direction: "top", className: "zone-label" }).openTooltip();
    };
    const move = (e: Leaflet.LeafletMouseEvent) => {
      if (!start || !ghost) return;
      const r = m.distance(start, e.latlng);
      ghost.setRadius(r);
      ghost.setTooltipContent(`${Math.round(r / 1000)} km`);
    };
    const up = () => {
      if (start && ghost) {
        const km = Math.max(5, Math.round(ghost.getRadius() / 1000));
        cb.current.onAdd({ lat: start.lat, lon: start.lng, radiusKm: km < 6 ? 50 : km });
        ghost.remove();
      }
      start = null;
      ghost = null;
      cb.current.onDrawing(false);
    };
    m.on("mousedown", down).on("mousemove", move).on("mouseup", up);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && cb.current.onDrawing(false);
    document.addEventListener("keydown", esc);
    return () => {
      ghost?.remove();
      m.off("mousedown", down).off("mousemove", move).off("mouseup", up);
      m.dragging.enable();
      m.getContainer().style.cursor = "";
      document.removeEventListener("keydown", esc);
    };
  }, [L, drawing]);

  function flyTo(hit: SearchHit) {
    map.current?.flyToBounds([offset(hit.lat, hit.lon, hit.radiusKm * 1.3, 180), offset(hit.lat, hit.lon, hit.radiusKm * 1.3, 0)], {
      maxZoom: 8,
      duration: 0.8,
    });
    onAdd({ lat: hit.lat, lon: hit.lon, radiusKm: hit.radiusKm, name: hit.name });
  }

  return (
    <div className="relative h-full w-full">
      <div ref={box} className="zone-map h-full w-full bg-sunk" />
      {inspector && <div className="absolute top-16 right-3 bottom-3 z-[1000] flex w-[320px] flex-col justify-start">{inspector}</div>}
      <div className="pointer-events-none absolute inset-x-3 top-3 z-[1000] flex items-start gap-2">
        <PlaceSearch onPick={flyTo} />
        <button
          type="button"
          onClick={() => setDrawing((d) => !d)}
          aria-pressed={drawing}
          className={`pointer-events-auto inline-flex h-[34px] shrink-0 items-center gap-1.5 rounded-lg border px-3 text-[13px] transition-colors ${
            drawing ? "border-amber bg-amber text-solid-fg" : "border-line bg-surface-4 text-fg hover:border-line-strong"
          }`}
        >
          <Plus size={15} strokeWidth={1.75} aria-hidden />
          {drawing ? "Drag on the map…" : "Zone"}
        </button>
      </div>
    </div>
  );
}

function addLayers(
  L: typeof Leaflet,
  m: Leaflet.Map,
  z: Zone,
  cb: { current: { onHover: (id: string | null) => void; onSelect: (id: string) => void; onChange: (id: string, p: Partial<Zone>) => void } },
): Layers {
  const circle = L.circle([z.lat, z.lon], { radius: z.radiusKm * 1000, color: z.color, weight: 2, fillOpacity: 0.16 }).addTo(m);
  const label = L.tooltip({ permanent: true, direction: "center", className: "zone-label" });
  circle.bindTooltip(label);
  circle.on("mouseover", () => cb.current.onHover(z.id));
  circle.on("mouseout", () => cb.current.onHover(null));
  circle.on("click", () => cb.current.onSelect(z.id));

  const handle = (cls: string) => L.divIcon({ className: `zone-handle ${cls}`, iconSize: [12, 12] });
  const center = L.marker([z.lat, z.lon], { draggable: true, icon: handle("zone-handle-center"), keyboard: false }).addTo(m);
  const edge = L.marker(offset(z.lat, z.lon, z.radiusKm, 90), { draggable: true, icon: handle("zone-handle-edge"), keyboard: false }).addTo(m);

  // Live updates touch Leaflet only; React hears about it on dragend.
  center.on("drag", () => {
    const c = center.getLatLng();
    circle.setLatLng(c);
    edge.setLatLng(offset(c.lat, c.lng, circle.getRadius() / 1000, 90));
  });
  center.on("dragend", () => {
    const c = center.getLatLng();
    cb.current.onChange(z.id, { lat: c.lat, lon: c.lng });
  });
  edge.on("drag", () => {
    const r = m.distance(circle.getLatLng(), edge.getLatLng());
    circle.setRadius(r);
    circle.setTooltipContent(`${Math.round(r / 1000)} km`);
  });
  edge.on("dragend", () => {
    cb.current.onChange(z.id, { radiusKm: Math.max(5, Math.round(circle.getRadius() / 1000)) });
  });
  return { circle, center, edge, label };
}

function PlaceSearch({ onPick }: { onPick: (h: SearchHit) => void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (q.trim().length < 3) return;
    const ctl = new AbortController();
    const t = setTimeout(() => {
      searchPlaces(q.trim(), ctl.signal)
        .then((h) => {
          setHits(h);
          setOpen(true);
        })
        .catch(() => {});
    }, 450);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [q]);

  return (
    <div className="pointer-events-auto relative w-full max-w-[380px]">
      <Search size={14} strokeWidth={1.5} aria-hidden className="absolute top-[10px] left-3 text-fg-4" />
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onFocus={() => hits.length && setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && hits[0]) {
            e.preventDefault();
            onPick(hits[0]);
            setOpen(false);
            setQ("");
          }
        }}
        placeholder="Search a port, strait, city…"
        aria-label="Search places"
        className="h-[34px] w-full rounded-lg border border-line bg-surface-4 pr-3 pl-9 text-[13px] text-fg outline-none placeholder:text-fg-4 focus:border-line-strong"
      />
      {open && q.trim().length >= 3 && (
        <ul role="listbox" className="absolute inset-x-0 top-[36px] overflow-hidden rounded-lg border border-line bg-surface-4 shadow-xl shadow-black/40">
          {hits.length === 0 && <li className="px-3 py-2 text-[13px] text-fg-4">No places found.</li>}
          {hits.map((h, i) => (
            <li key={i}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onPick(h);
                  setOpen(false);
                  setQ("");
                }}
                className="block w-full px-3 py-2 text-left hover:bg-surface-3"
              >
                <span className="block text-[14px] text-fg">{h.name}</span>
                <span className="block truncate text-[12px] text-fg-4">
                  {h.label} · {h.radiusKm} km
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
