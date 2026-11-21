"use client";

import * as React from "react";
import { useInView, useLoop, useStillness } from "../iso/live";
import {
  ART, DRUM_R, DRUM_X, HEIGHT, HOLE_ROWS, HOLE_STEP, PAPER, PAPER_MATRIX, PEN_X, SCALE_TOP, SPEED, WIDTH,
  carriageAt, drumMarks, lampPath, windowText, zOfStories,
} from "./geometry";
import {
  BASELINE, DAY_SECONDS, EVERY_DAYS, PEAK, SIGMA, SPIKE_DAYS, THRESHOLD, TOPIC, WINDOW_DAYS, Z_ALERT,
  amberSpan, inkIsAmber, storiesAt, zOf, type Spike,
} from "./model";
import "./seismograph.css";

const r1 = (n: number) => Math.round(n * 10) / 10;
const fmt = (z: number) => {
  const text = z.toFixed(1);
  return text === "-0.0" ? "0.0" : text.replace("-", "−");
};

/** Printed grid that does not move: a story line every 5, a heavier one every 10. */
const STATIC_GRID = (() => {
  const minor: string[] = [];
  const major: string[] = [];
  for (let stories = 0; stories <= SCALE_TOP; stories += 5) {
    const w = r1(zOfStories(stories));
    (stories % 10 === 0 ? major : minor).push(`M${PAPER.u0} ${w}H${PAPER.u1}`);
  }
  return { minor: minor.join(""), major: major.join(""), threshold: `M${PAPER.u0} ${r1(zOfStories(THRESHOLD))}H${PAPER.u1}` };
})();
const PAPER_RECT = `M${PAPER.u0} ${PAPER.w0}H${PAPER.u1}V${PAPER.w1}H${PAPER.u0}Z`;
const W_BOTTOM = zOfStories(0);
const W_TOP = zOfStories(SCALE_TOP);

/** Where the still frame sits under reduced motion: the pen at the top of a spike. */
const FIRST_SPIKE = 3;
const STILL_DAY = FIRST_SPIKE + 1.6;

const traceBetween = (from: number, to: number, now: number, spikes: Spike[], step: number) => {
  const points: string[] = [];
  const count = Math.max(1, Math.ceil((to - from) / step));
  for (let index = 0; index <= count; index++) {
    const day = from + ((to - from) * index) / count;
    points.push(`${index ? "L" : "M"}${r1(PEN_X - (now - day) * SPEED)} ${r1(zOfStories(storiesAt(day, spikes)))}`);
  }
  return points.join("");
};

export function Seismograph() {
  const stage = React.useRef<HTMLDivElement>(null);
  const svg = React.useRef<SVGSVGElement>(null);
  const dayMinor = React.useRef<SVGPathElement>(null);
  const dayMajor = React.useRef<SVGPathElement>(null);
  const holes = React.useRef<SVGPathElement>(null);
  const trace = React.useRef<SVGPathElement>(null);
  const amber = React.useRef<SVGPathElement>(null);
  const ink = React.useRef<SVGCircleElement>(null);
  const carriage = React.useRef<SVGGElement>(null);
  const seams = React.useRef<SVGPathElement[]>([]);
  const bolts = React.useRef<SVGPathElement[]>([]);
  const screen = React.useRef<SVGTextElement>(null);
  const readout = React.useRef<HTMLSpanElement>(null);
  const announce = React.useRef<HTMLSpanElement>(null);

  const still = useStillness();
  const inView = useInView(stage);
  const state = React.useRef({ day: 0, spikes: [{ start: FIRST_SPIKE - EVERY_DAYS }, { start: FIRST_SPIKE }] as Spike[], peak: -Infinity, alert: false });

  const draw = React.useCallback(() => {
    const s = state.current;
    const { day, spikes } = s;
    const scroll = day * SPEED;

    // Day lines printed on the paper, travelling with it.
    const minor: string[] = [];
    const major: string[] = [];
    const first = Math.ceil(day - (PEN_X - PAPER.u0) / SPEED);
    const last = Math.floor(day + (PAPER.u1 - PEN_X) / SPEED);
    for (let d = first; d <= last; d++) {
      const u = r1(PEN_X - (day - d) * SPEED);
      if (u <= PAPER.u0 || u >= PAPER.u1) continue;
      (((d % 5) + 5) % 5 === 0 ? major : minor).push(`M${u} ${r1(W_BOTTOM)}V${r1(W_TOP)}`);
    }
    dayMinor.current?.setAttribute("d", minor.join(""));
    dayMajor.current?.setAttribute("d", major.join(""));

    // Sprocket holes along both margins.
    const hole: string[] = [];
    const offset = (((-scroll) % HOLE_STEP) + HOLE_STEP) % HOLE_STEP;
    for (let u = PAPER.u0 + 2 + offset; u <= PAPER.u1 - 2; u += HOLE_STEP) {
      for (const w of HOLE_ROWS) hole.push(`M${r1(u - 0.8)} ${w}a.8 .8 0 1 0 1.6 0a.8 .8 0 1 0-1.6 0`);
    }
    holes.current?.setAttribute("d", hole.join(""));

    // The record: off-white ink, amber from the threshold crossing until the spike settles.
    const from = day - WINDOW_DAYS;
    trace.current?.setAttribute("d", traceBetween(from, day, day, spikes, 0.1));
    const amberPaths: string[] = [];
    for (const spike of spikes) {
      const [a, b] = amberSpan(spike);
      const lo = Math.max(a, from);
      const hi = Math.min(b, day);
      if (hi > lo) amberPaths.push(traceBetween(lo, hi, day, spikes, 0.04));
    }
    amber.current?.setAttribute("d", amberPaths.join(""));

    const stories = storiesAt(day, spikes);
    const penW = zOfStories(stories);
    ink.current?.setAttribute("cy", String(r1(penW)));
    carriage.current?.setAttribute("transform", carriageAt(penW));

    // Drums turn with the paper: the surface speed equals the paper speed.
    const angle = scroll / DRUM_R;
    [DRUM_X.take, DRUM_X.feed].forEach((x, index) => {
      const marks = drumMarks(x, angle + index * 1.1);
      bolts.current[index]?.setAttribute("d", marks.holes);
      const seam = seams.current[index];
      if (seam) {
        seam.setAttribute("d", marks.seam);
        seam.setAttribute("opacity", String(Math.max(0, r1(marks.seamAlpha))));
      }
    });

    // Readout: live z, which counts up while the pen climbs and holds its peak during the alert.
    const alert = inkIsAmber(day, spikes);
    const z = zOf(stories);
    s.peak = alert ? Math.max(s.peak, z) : -Infinity;
    const shownZ = alert ? s.peak : z;
    const text = alert ? `ALERT · ${Math.round(BASELINE + shownZ * SIGMA)} stories · z ${fmt(shownZ)}` : `${Math.round(stories)} stories/day · z ${fmt(z)}`;
    if (readout.current && readout.current.textContent !== text) readout.current.textContent = text;
    const display = `z ${fmt(shownZ)}`;
    if (screen.current && screen.current.textContent !== display) screen.current.textContent = display;
    if (alert !== s.alert) {
      s.alert = alert;
      if (alert) svg.current?.closest(".sg")?.setAttribute("data-alert", "");
      else svg.current?.closest(".sg")?.removeAttribute("data-alert");
      if (announce.current) announce.current.textContent = alert ? `Coverage alert: ${TOPIC.toLowerCase()} crossed z ${Z_ALERT}, peaking at ${PEAK} stories, z 4.2.` : "";
    }
  }, []);

  const schedule = React.useCallback(() => {
    const s = state.current;
    let latest = s.spikes[s.spikes.length - 1];
    while (latest.start + EVERY_DAYS < s.day + 1) {
      latest = { start: latest.start + EVERY_DAYS };
      s.spikes.push(latest);
    }
    s.spikes = s.spikes.filter((spike) => spike.start + SPIKE_DAYS > s.day - WINDOW_DAYS - 1);
  }, []);

  useLoop((dt, calm) => {
    if (calm) return false;
    state.current.day += dt / DAY_SECONDS;
    schedule();
    draw();
    return true;
  }, inView && !still);

  React.useEffect(() => {
    if (still) state.current.day = STILL_DAY;
    draw();
  }, [still, draw]);

  /** Tap or press Enter: news breaks now. A spike starts unless one is already running. */
  const strike = React.useCallback(() => {
    const s = state.current;
    const running = s.spikes.some((spike) => s.day - spike.start > -0.01 && s.day - spike.start < SPIKE_DAYS + 1);
    if (running) return;
    s.spikes = s.spikes.filter((spike) => spike.start <= s.day);
    s.spikes.push({ start: s.day });
    if (still) {
      s.day += 1.6;
      draw();
    }
  }, [still, draw]);

  return (
    <figure className="sg iso">
      <div className="sg-card">
        <div className="sg-corners" aria-hidden="true">
          <span data-corner="fig">Fig. 1</span>
          <span data-corner="title">Coverage seismograph</span>
          <span data-corner="hint">{still ? "Tap to log a spike" : "Tap to break a story"}</span>
          <span data-corner="readout" ref={readout}>
            9 stories/day · z 0.0
          </span>
        </div>
        <div
          ref={stage}
          className="sg-stage"
          role="button"
          tabIndex={0}
          aria-label={`Coverage seismograph for ${TOPIC.toLowerCase()}. Press to simulate a burst of coverage.`}
          onPointerDown={strike}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              strike();
            }
          }}
        >
          <svg
            ref={svg}
            className="iso-svg"
            viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
            role="img"
            aria-label={`A chart recorder on a bench. Paper runs from a supply drum on the right to a take-up drum on the left, past a pen on a vertical rail. The pen traces stories per day about ${TOPIC.toLowerCase()} over a 30-day window: flat near ${BASELINE} a day, then a spike to ${PEAK} stories, z 4.2, above the z ${Z_ALERT} alert line, drawn in amber.`}
            focusable="false"
          >
            <g dangerouslySetInnerHTML={{ __html: ART.back }} />
            {[0, 1].map((index) => (
              <path key={index} ref={(node) => { if (node) seams.current[index] = node; }} className="iso-line" data-tone="lo" />
            ))}
            <g transform={PAPER_MATRIX}>
              <path className="sg-paper" d={PAPER_RECT} />
              <path className="iso-line" data-tone="faint" d={STATIC_GRID.minor} />
              <path ref={dayMinor} className="iso-line" data-tone="faint" />
              <path className="iso-line" data-tone="lo" d={STATIC_GRID.major} />
              <path ref={dayMajor} className="iso-line" data-tone="lo" />
              <path className="iso-line sg-threshold" d={STATIC_GRID.threshold} />
              <path ref={holes} className="sg-holes" />
              <path className="iso-line" data-tone="mid" d={PAPER_RECT} />
              <path ref={trace} className="iso-line sg-trace" />
              <path ref={amber} className="iso-line sg-trace-amber" />
              <circle ref={ink} className="sg-ink" cx={PEN_X} cy={zOfStories(BASELINE)} r={1.1} />
            </g>
            <g dangerouslySetInnerHTML={{ __html: ART.front }} />
            {[0, 1].map((index) => (
              <path key={index} ref={(node) => { if (node) bolts.current[index] = node; }} className="iso-line" data-tone="lo" />
            ))}
            <g ref={carriage} dangerouslySetInnerHTML={{ __html: ART.carriage }} />
            <g dangerouslySetInnerHTML={{ __html: ART.box }} />
            <path className="sg-lamp" d={lampPath} />
            <text ref={screen} className="sg-screen" transform={windowText} fontSize={8.5} textAnchor="middle">
              z 0.0
            </text>
            <g dangerouslySetInnerHTML={{ __html: ART.cable }} />
          </svg>
        </div>
      </div>
      <figcaption className="sg-caption">
        Stories per day about the Strait of Hormuz and energy, over a 30-day window. The baseline is {BASELINE} a day (σ {SIGMA}); an alert fires at z {Z_ALERT} with at least 5 stories. A
        day of {PEAK} stories is z 4.2.
      </figcaption>
      <span ref={announce} className="sg-sr" aria-live="polite" />
    </figure>
  );
}
