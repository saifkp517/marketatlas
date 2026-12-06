"use client";

import { useRef } from "react";
import { ChevronLeft, ChevronRight, Pause, Play, SkipForward } from "lucide-react";
import { utcLabel, type Model } from "@/lib/observatory";

const SPEEDS = [1, 2, 4] as const;
export type Speed = (typeof SPEEDS)[number];

/**
 * Date scrubber + playback. The track is the range's frames: bar height = all headlines in the
 * frame (measured); the strip under it marks frames with ingest gaps (hatched red: GDELT files not
 * ingested, so silence there is missing data, not inactivity).
 */
export function Scrubber({
  m,
  k,
  setK,
  playing,
  setPlaying,
  speed,
  setSpeed,
}: {
  m: Model;
  k: number;
  setK: (k: number) => void;
  playing: boolean;
  setPlaying: (p: boolean) => void;
  speed: Speed;
  setSpeed: (s: Speed) => void;
}) {
  const K = m.d.frame.frames;
  const fb = m.d.frame.firstBucket;
  const track = useRef<HTMLDivElement>(null);
  const vols = Array.from({ length: K }, (_, i) => m.d.totals[fb + i] ?? 0);
  const maxV = Math.max(1, ...vols);
  const cov = Array.from({ length: K }, (_, i) => m.coverage(m.windowStart + i * m.B, m.frameEnd(i)));
  const pick = (clientX: number) => {
    const r = track.current!.getBoundingClientRect();
    const x = Math.min(Math.max(0, clientX - r.left), r.width - 1);
    setK(Math.min(K - 1, Math.floor((x / r.width) * K)));
  };
  const latest = k === K - 1;
  const btn = "grid h-7 w-7 place-items-center rounded-md border border-line text-fg-3 transition-colors hover:border-line-strong hover:text-fg disabled:opacity-40";
  return (
    <div className="w-full">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btn} onClick={() => setK(Math.max(0, k - 1))} disabled={k === 0} aria-label="Previous frame" title="Previous frame (←)">
          <ChevronLeft size={14} strokeWidth={1.75} />
        </button>
        <button
          type="button"
          className={`${btn} ${playing ? "border-line-strong bg-surface-4 text-fg" : ""}`}
          onClick={() => {
            if (!playing && latest) setK(0);
            setPlaying(!playing);
          }}
          aria-label={playing ? "Pause replay" : "Play replay"}
          title={playing ? "Pause (space)" : "Play from here (space)"}
        >
          {playing ? <Pause size={12} strokeWidth={2} /> : <Play size={12} strokeWidth={2} />}
        </button>
        <button type="button" className={btn} onClick={() => setK(Math.min(K - 1, k + 1))} disabled={latest} aria-label="Next frame" title="Next frame (→)">
          <ChevronRight size={14} strokeWidth={1.75} />
        </button>
        <button type="button" className={btn} onClick={() => setK(K - 1)} disabled={latest} aria-label="Jump to latest" title="Latest (End)">
          <SkipForward size={13} strokeWidth={1.75} />
        </button>
        <div role="group" aria-label="Replay speed" className="ml-1 inline-flex gap-0.5 rounded-lg border border-line bg-sunk p-0.5">
          {SPEEDS.map((s) => (
            <button
              key={s}
              type="button"
              aria-pressed={speed === s}
              onClick={() => setSpeed(s)}
              className={`h-6 rounded-md px-2 font-mono text-[11px] transition-colors ${speed === s ? "bg-surface-4 text-fg" : "text-fg-3 hover:bg-surface-3"}`}
            >
              {s}×
            </button>
          ))}
        </div>
        <p className="ml-auto font-mono text-[12px] text-fg-2 tabular-nums" aria-live="off">
          <span className="text-fg-4">as of </span>
          {utcLabel(m.frameEnd(k))} UTC
          <span className="text-fg-4">
            {" "}
            · frame {k + 1}/{K} · {m.d.frame.bucketHours}h steps
          </span>
          {latest ? <span className="ml-2 text-fg-3">latest</span> : <span className="ml-2 text-amber">replay</span>}
        </p>
      </div>
      <div
        ref={track}
        role="slider"
        tabIndex={0}
        aria-label="Moment shown"
        aria-valuemin={1}
        aria-valuemax={K}
        aria-valuenow={k + 1}
        aria-valuetext={`${utcLabel(m.frameEnd(k))} UTC`}
        className="relative mt-2 h-[38px] cursor-ew-resize touch-none select-none outline-none focus-visible:ring-1 focus-visible:ring-line-strong"
        onPointerDown={(e) => {
          (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          setPlaying(false);
          pick(e.clientX);
        }}
        onPointerMove={(e) => e.buttons === 1 && pick(e.clientX)}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") setK(Math.max(0, k - 1));
          else if (e.key === "ArrowRight") setK(Math.min(K - 1, k + 1));
          else if (e.key === "Home") setK(0);
          else if (e.key === "End") setK(K - 1);
          else return;
          e.preventDefault();
        }}
      >
        <div className="absolute inset-x-0 top-0 flex h-[28px] items-end gap-px">
          {vols.map((v, i) => (
            <div
              key={i}
              className="flex-1 transition-colors"
              style={{ height: `${Math.max(4, (v / maxV) * 100)}%`, background: i <= k ? "var(--fg-3)" : "var(--line)" }}
              title={`${utcLabel(m.windowStart + i * m.B)}: ${v} headlines`}
            />
          ))}
        </div>
        <div className="absolute inset-x-0 bottom-0 flex h-[6px] gap-px">
          {cov.map((c, i) => (
            <div
              key={i}
              className="flex-1"
              style={
                c === null
                  ? { background: "transparent" }
                  : c < 0.999
                    ? { background: "repeating-linear-gradient(45deg, var(--danger) 0 2px, transparent 2px 4px)", opacity: c < 0.5 ? 1 : 0.6 }
                    : { background: "var(--surface-4)" }
              }
              title={c === null ? "Coverage not recorded" : c < 0.999 ? `Ingest gap: ${Math.round(c * 100)}% of GDELT files ingested` : "All files ingested"}
            />
          ))}
        </div>
        <div className="pointer-events-none absolute top-[-3px] bottom-[-3px] w-px bg-fg" style={{ left: `${((k + 1) / K) * 100}%` }}>
          <span className="absolute -top-0.5 -left-[3px] h-[7px] w-[7px] bg-fg" />
        </div>
      </div>
      <div className="mt-1 flex justify-between font-mono text-[10.5px] text-fg-4 tabular-nums">
        <span>{utcLabel(m.windowStart)}</span>
        <span className="hidden sm:inline">bars: headlines per frame · hatched: ingest gap (missing data)</span>
        <span>{utcLabel(m.asOf)}</span>
      </div>
    </div>
  );
}
