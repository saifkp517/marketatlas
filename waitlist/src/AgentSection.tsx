import { useEffect, useRef, useState } from "react";
import { motion, useInView, useReducedMotion } from "framer-motion";
import { Reveal, REVEAL_DURATION } from "./Reveal";

type Line = { speaker: "You" | "Agent"; text: string };

const LINES: Line[] = [
  { speaker: "You", text: "I'm covering Middle East energy." },
  { speaker: "Agent", text: "Watch the Strait of Hormuz and the Red Sea. I'll filter for shipping disruptions and oil-price events, and skip routine diplomatic visits. I'd suggest an alert to #energy-desk on Slack when coverage spikes above 3σ." },
  { speaker: "Agent", text: "✓ Approved. \"Gulf Energy\" is live and watching." },
];

const PROPOSAL = [
  ["Zones", "Strait of Hormuz, Red Sea"],
  ["Themes", "Energy, Shipping"],
  ["Alert", "above 3σ → #energy-desk (Slack)"],
] as const;

// Seconds from start. Agent lines show "typing…" for TYPING s before revealing.
const STARTS = [0.3, 1.0, 5.0];
const TYPING = 0.8;
const REVEAL = 0.45;
const BLOCK_IN = 2.6;
const PRESS = 3.8;
const APPROVED = PRESS + 0.3;
const DONE = STARTS[2] + TYPING + REVEAL + 0.4;

// The transcript waits for the heading and intro line to finish revealing.
const LINE_DELAY = 0.08;
const LEAD_IN = LINE_DELAY + REVEAL_DURATION;

type Phase = "hidden" | "typing" | "shown";
type Approval = "hidden" | "pending" | "pressed" | "approved";

export function AgentSection() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, amount: 0.4 });
  const reduced = useReducedMotion();
  const [phases, setPhases] = useState<Phase[]>(() => LINES.map(() => "hidden"));
  const [approval, setApproval] = useState<Approval>("hidden");
  const [finished, setFinished] = useState(false);
  const [run, setRun] = useState(0);

  useEffect(() => {
    if (!inView) return;
    if (reduced) {
      setPhases(LINES.map(() => "shown"));
      setApproval("approved");
      setFinished(true);
      return;
    }
    setPhases(LINES.map(() => "hidden"));
    setApproval("hidden");
    setFinished(false);
    const timers: number[] = [];
    const lead = run === 0 ? LEAD_IN : 0;
    const at = (seconds: number, fn: () => void) => timers.push(window.setTimeout(fn, (lead + seconds) * 1000));
    const set = (index: number, phase: Phase) =>
      setPhases((current) => current.map((value, i) => (i === index ? phase : value)));
    LINES.forEach((line, index) => {
      if (line.speaker === "Agent") {
        at(STARTS[index], () => set(index, "typing"));
        at(STARTS[index] + TYPING, () => set(index, "shown"));
      } else {
        at(STARTS[index], () => set(index, "shown"));
      }
    });
    at(BLOCK_IN, () => setApproval("pending"));
    at(PRESS, () => setApproval("pressed"));
    at(APPROVED, () => setApproval("approved"));
    at(DONE, () => setFinished(true));
    return () => timers.forEach(window.clearTimeout);
  }, [inView, reduced, run]);

  return (
    <section className="agent" aria-labelledby="agent-heading">
      <div className="agent-copy">
        <Reveal>
          <h2 id="agent-heading">Not sure where to look? Ask the agent.</h2>
        </Reveal>
        <Reveal delay={LINE_DELAY}>
          <p className="section-line">It turns your question into a project: the right places, the right themes, watched for as long as you need, and reported whenever you ask.</p>
        </Reveal>
      </div>
      <div className="transcript" ref={ref} role="region" aria-label="Example conversation with the agent: it proposes a project called Gulf Energy, watching the Strait of Hormuz and the Red Sea for energy and shipping news, alerting above 3σ to #energy-desk on Slack, and the user approves it.">
        <ol className="transcript-lines">
          {LINES.flatMap((line, index) => {
            const phase = phases[index];
            const agent = line.speaker === "Agent";
            const item = (
              <li key={`${run}-${index}`} className={agent ? "t-line t-agent" : "t-line t-you"}>
                <span className="t-speaker">{line.speaker}</span>
                <span className="t-body">
                  {agent ? (
                    <motion.span
                      className="t-text"
                      initial={false}
                      animate={phase === "shown" ? { opacity: 1, clipPath: "inset(0 0% 0 0)" } : { opacity: 0, clipPath: "inset(0 100% 0 0)" }}
                      transition={reduced ? { duration: 0 } : { duration: REVEAL, ease: "easeOut" }}
                    >
                      {line.text}
                    </motion.span>
                  ) : (
                    <motion.span
                      className="t-text"
                      initial={false}
                      animate={phase === "shown" ? { opacity: 1, y: 0 } : { opacity: 0, y: 8 }}
                      transition={reduced ? { duration: 0 } : { duration: 0.4, ease: "easeOut" }}
                    >
                      {line.text}
                    </motion.span>
                  )}
                  {agent && phase === "typing" && <span className="t-typing" aria-hidden="true">typing…</span>}
                </span>
              </li>
            );
            if (index !== 1) return [item];
            return [item, (
              <li key={`${run}-approval`} className="t-line t-approval">
                <span className="t-speaker" />
                <motion.div
                  className="proposal"
                  initial={false}
                  animate={approval === "hidden" ? { opacity: 0, y: 6 } : { opacity: 1, y: 0 }}
                  transition={reduced ? { duration: 0 } : { duration: 0.4, ease: "easeOut" }}
                >
                  <p className="proposal-title">PROPOSED PROJECT · Gulf Energy</p>
                  <dl className="proposal-fields">
                    {PROPOSAL.map(([label, value]) => (
                      <div key={label}>
                        <dt>{label}</dt>
                        <dd>{value}</dd>
                      </div>
                    ))}
                  </dl>
                  <div className="proposal-actions" aria-hidden="true">
                    <span className="proposal-slot">
                      <motion.button
                        type="button"
                        tabIndex={-1}
                        className={approval === "pressed" ? "btn-sm btn-primary is-pressed" : "btn-sm btn-primary"}
                        animate={{ opacity: approval === "approved" ? 0 : 1 }}
                        transition={reduced ? { duration: 0 } : { duration: 0.25 }}
                      >
                        Approve
                      </motion.button>
                      <motion.span
                        className="proposal-approved"
                        animate={{ opacity: approval === "approved" ? 1 : 0 }}
                        transition={reduced ? { duration: 0 } : { duration: 0.25 }}
                      >
                        ✓ Approved
                      </motion.span>
                    </span>
                    <motion.button
                      type="button"
                      tabIndex={-1}
                      className="btn-sm btn-secondary"
                      animate={{ opacity: approval === "approved" ? 0 : 1 }}
                      transition={reduced ? { duration: 0 } : { duration: 0.25 }}
                    >
                      Edit
                    </motion.button>
                  </div>
                </motion.div>
              </li>
            )];
          })}
        </ol>
        <button
          type="button"
          className="replay"
          onClick={() => setRun((value) => value + 1)}
          style={{ visibility: finished && !reduced ? "visible" : "hidden" }}
        >
          ↻ Replay
        </button>
      </div>
    </section>
  );
}
