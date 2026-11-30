"use client";

import "leaflet/dist/leaflet.css";
import type * as Leaflet from "leaflet";
import { useEffect, useRef, useState } from "react";
import type { Place } from "@/lib/intel";

// Where stories happen: one dot per place their headlines name, sized by how many headlines
// name it. Escalating storylines in amber; places only commentary names are faint.
export function PlacesMap({
  places,
  height = 360,
  onOpen,
}: {
  places: Place[];
  height?: number;
  /** Click on a dot: open its storyline. */
  onOpen?: (storylineId: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [L, setL] = useState<typeof Leaflet | null>(null);
  const map = useRef<Leaflet.Map | null>(null);
  const layer = useRef<Leaflet.LayerGroup | null>(null);
  const open = useRef(onOpen);
  useEffect(() => {
    open.current = onOpen;
  });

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
    const m = L.map(box.current, {
      zoomControl: false,
      worldCopyJump: true,
      scrollWheelZoom: false,
      attributionControl: true,
    }).setView([25, 52], 5);
    L.control.zoom({ position: "bottomright" }).addTo(m);
    L.tileLayer("https://tiles.stadiamaps.com/tiles/alidade_smooth_dark/{z}/{x}/{y}{r}.png", {
      maxZoom: 20,
      attribution:
        '&copy; <a href="https://stadiamaps.com/">Stadia Maps</a> &copy; <a href="https://openmaptiles.org/">OpenMapTiles</a> &copy; <a href="https://www.openstreetmap.org/copyright">OSM</a>',
    }).addTo(m);
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
    };
  }, [L]);

  useEffect(() => {
    const m = map.current;
    const g = layer.current;
    if (!L || !m || !g) return;
    g.clearLayers();
    const css = getComputedStyle(document.documentElement);
    const color = (v: string) => css.getPropertyValue(v).trim();
    const max = Math.max(1, ...places.map((p) => p.headlines));
    // biggest first, so small dots stay on top and clickable
    for (const p of [...places].sort((a, b) => b.headlines - a.headlines)) {
      const tone = p.trend === "escalating" ? color("--amber") : p.incident ? color("--fg") : color("--fg-4");
      const dot = L.circleMarker([p.lat, p.lon], {
        radius: 4 + 14 * Math.sqrt(p.headlines / max),
        color: tone,
        weight: 1,
        fillColor: tone,
        fillOpacity: p.incident ? 0.35 : 0.15,
      });
      dot.bindTooltip(
        `<span class="places-tip-name">${esc(p.name)}</span><span class="places-tip-meta">${p.headlines} ${
          p.headlines === 1 ? "headline" : "headlines"
        } · ${esc(p.title)}</span>`,
        { className: "places-tip", direction: "top", offset: [0, -4] },
      );
      dot.on("click", () => open.current?.(p.storylineId));
      dot.addTo(g);
    }
    const core = corePlaces(places);
    if (core.length) m.fitBounds(L.latLngBounds(core.map((p) => [p.lat, p.lon])), { padding: [40, 40], maxZoom: 7 });
  }, [L, places]);

  return (
    <div
      ref={box}
      style={{ height }}
      className="zone-map w-full border border-line bg-bg"
      role="img"
      aria-label={`Map of ${places.length} places named in the headlines`}
    />
  );
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

// The view fits the busiest place and what lies within 2,500 km of it, so headlines that also
// name a far-off capital ("Washington said") do not zoom the map out to the whole world.
// Those places still get a dot.
const CORE_KM = 2500;

function corePlaces(places: Place[]) {
  const top = places.reduce<Place | null>((a, p) => (!a || p.headlines > a.headlines ? p : a), null);
  return top ? places.filter((p) => km(top, p) <= CORE_KM) : [];
}

function km(a: Place, b: Place) {
  const r = Math.PI / 180;
  const h =
    Math.sin(((b.lat - a.lat) * r) / 2) ** 2 +
    Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
