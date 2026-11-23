import * as React from "react";
import { AnimatePresence, motion } from "framer-motion";
import { useInView, useLoop, useStillness } from "../iso/live";
import {
  ART, DRUM_R, DRUM_X, HEIGHT, HOLE_ROWS, HOLE_STEP, PAPER, PAPER_MATRIX, PEN_X, SCALE_TOP, SPEED, WIDTH,
  carriageAt, drumMarks, lampPath, windowText, zOfStories,
} from "./geometry";
import {
  BASELINE, DAY_SECONDS, EVERY_DAYS, SPIKE_DAYS, THRESHOLD, WINDOW_DAYS,
  amberSpan, articlesAt, phaseAt, storiesAt, type Phase, type Spike,
} from "./model";
import { SCENARIOS, labelOf, scenarioAt } from "./scenarios";
import "./seismograph.css";

const r1 = (n: number) => Math.round(n * 10) / 10;

// After a tap during a spike, the needle settles this long (days) before the next one starts.
const SETTLE_GAP = 0.4;
// The alert card stays up this long, then the recorder is clear until the next spike.
const CARD_MS = 8000;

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
  const title = React.useRef<HTMLSpanElement>(null);
  // Which scenario's alert card is up (index into SCENARIOS), or null.
  const [card, setCard] = React.useState<number | null>(null);
  const cardTimer = React.useRef<number | undefined>(undefined);
  React.useEffect(() => () => window.clearTimeout(cardTimer.current), []);

  const still = useStillness();
  const inView = useInView(stage);
  // Random start on load; the spike already on the paper is the scenario before it.
  const [first] = React.useState(() => Math.floor(Math.random() * SCENARIOS.length));
  const state = React.useRef({
    day: 0,
    spikes: [{ start: FIRST_SPIKE - EVERY_DAYS, scenario: first - 1 }, { start: FIRST_SPIKE, scenario: first }] as Spike[],
    alert: false,
    label: first - 1, // scenario shown in the title: the latest spike that has started
    cardFor: Number.NaN, // start day of the spike whose card was last shown
  });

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

    // Title: the scenario of the latest spike that has started. A new one starting clears the old card.
    const started = spikes.filter((spike) => spike.start <= day);
    const label = started.length ? started[started.length - 1].scenario : s.label;
    if (label !== s.label) {
      s.label = label;
      if (title.current) title.current.textContent = labelOf(scenarioAt(label));
      setCard(null);
    }

    // Readout and window: state label, and the live article count in this scenario's own scale.
    const text: Phase = phaseAt(day, spikes);
    if (readout.current && readout.current.textContent !== text) readout.current.textContent = text;
    const display = String(articlesAt(stories, s.label));
    if (screen.current && screen.current.textContent !== display) screen.current.textContent = display;

    // Alert: the card slides in once a spike's ink crosses the line, and leaves after CARD_MS.
    const amberNow = spikes.filter((spike) => {
      const [a0, a1] = amberSpan(spike);
      return day >= a0 && day < a1;
    });
    const alert = amberNow.length > 0;
    if (alert !== s.alert) {
      s.alert = alert;
      if (alert) svg.current?.closest(".sg")?.setAttribute("data-alert", "");
      else svg.current?.closest(".sg")?.removeAttribute("data-alert");
    }
    const latest = amberNow[amberNow.length - 1];
    if (latest && latest.start !== s.cardFor) {
      s.cardFor = latest.start;
      const sc = scenarioAt(latest.scenario);
      setCard(latest.scenario);
      window.clearTimeout(cardTimer.current);
      cardTimer.current = window.setTimeout(() => setCard(null), CARD_MS);
      if (announce.current)
        announce.current.textContent = `Alert: ${sc.place}, ${sc.topic}. Coverage spiking: ${sc.current} articles versus a usual ${sc.baseline}. Driving it: ${sc.clusters.map(([h]) => h).join("; ")}.`;
    }
  }, []);

  const schedule = React.useCallback(() => {
    const s = state.current;
    let latest = s.spikes[s.spikes.length - 1];
    while (latest.start + EVERY_DAYS < s.day + 1) {
      latest = { start: latest.start + EVERY_DAYS, scenario: latest.scenario + 1 };
      s.spikes.push(latest);
    }
    // Drop spikes that have scrolled off the paper, but always keep the newest: with spikes spaced
    // wider than the paper window, dropping it emptied the list and stopped the loop.
    const newest = s.spikes[s.spikes.length - 1];
    s.spikes = s.spikes.filter((spike) => spike === newest || spike.start + SPIKE_DAYS > s.day - WINDOW_DAYS - 1);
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

  /**
   * Tap or press Enter: play the next scenario. The open card fades at once; if a spike is still
   * running, the next one waits for the needle to settle. A tap while one is already queued is ignored.
   */
  const strike = React.useCallback(() => {
    const s = state.current;
    if (s.spikes.some((spike) => spike.start > s.day + 0.01 && spike.start - s.day < EVERY_DAYS - 1)) return;
    setCard(null);
    const past = s.spikes.filter((spike) => spike.start <= s.day);
    const last = past[past.length - 1];
    const running = last && s.day - last.start < SPIKE_DAYS;
    const start = running && !still ? last.start + SPIKE_DAYS + SETTLE_GAP : s.day;
    s.spikes = [...past, { start, scenario: (last?.scenario ?? s.label) + 1 }];
    if (still) {
      // Reduced motion: jump straight to the next spike's peak.
      s.spikes = s.spikes.filter((spike) => spike.start === start || spike.start + SPIKE_DAYS < start);
      s.day = start + 1.6;
      draw();
    }
  }, [still, draw]);

  const shown = card === null ? null : scenarioAt(card);
  // The spike already on the paper at load is the one before `first`; the title starts there.
  const initial = scenarioAt(first - 1);

  return (
    <figure className="sg iso">
      <div className="sg-card">
        <div className="sg-corners" aria-hidden="true">
          <span data-corner="fig">Fig. 1</span>
          <span data-corner="title" ref={title}>{labelOf(initial)}</span>
          <span data-corner="hint">Tap to trigger a spike</span>
          <span data-corner="readout" ref={readout}>
            Quiet
          </span>
        </div>
        <div
          ref={stage}
          className="sg-stage"
          role="button"
          tabIndex={0}
          aria-label="Coverage recorder. Press to trigger a coverage spike for the next example place and topic."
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
            aria-label="A chart recorder on a bench. Paper runs from a supply drum on the right to a take-up drum on the left, past a pen on a vertical rail. The pen traces daily coverage of a place and topic: flat near its usual level, then a jump well above the alert line, drawn in amber."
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
              {initial.baseline}
            </text>
            <g dangerouslySetInnerHTML={{ __html: ART.cable }} />
          </svg>
        </div>
        <AnimatePresence>
          {shown && (
            <motion.div
              key={card}
              className="sg-alert"
              aria-hidden="true"
              initial={still ? { opacity: 0 } : { opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              exit={still ? { opacity: 0 } : { opacity: 0, y: 6 }}
              transition={{ duration: still ? 0.15 : 0.35, ease: [0.22, 1, 0.36, 1] }}
            >
              <div className="sg-alert-head">
                <span className="sg-alert-tag">Alert · {shown.place} · {shown.topic}</span>
                <span className="sg-alert-end">
                  <span className="sg-alert-time"><i className="sg-dot" />{shown.time}</span>
                  <button
                    type="button"
                    className="sg-x"
                    aria-label="Dismiss alert"
                    onPointerDown={(event) => event.stopPropagation()}
                    onClick={() => {
                      window.clearTimeout(cardTimer.current);
                      setCard(null);
                    }}
                  >
                    ×
                  </button>
                </span>
              </div>
              <p className="sg-alert-title">
                Coverage spiking: {shown.current} articles vs. a usual {shown.baseline}
              </p>
              <p className="sg-alert-label">What's driving it</p>
              <ol className="sg-alert-list">
                {shown.clusters.map(([headline, outlets, tag]) => (
                  <li key={headline}>
                    <span className="sg-alert-headline">{headline}</span>
                    <span className="sg-alert-meta"> · {outlets} outlets · <span data-tag={tag}>{tag}</span></span>
                  </li>
                ))}
              </ol>
              <div className="sg-alert-actions">
                <span className="sg-btn sg-btn-primary">Open report</span>
                <span className="sg-btn">Follow a story</span>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      <figcaption className="sg-caption">
        When coverage of a place and topic jumps well above normal, you get an alert with the stories behind the spike, each linked to its sources. Updated every 15 minutes from GDELT. Summaries come from headlines only.
      </figcaption>
      <span ref={announce} className="sg-sr" aria-live="polite" />
    </figure>
  );
}
