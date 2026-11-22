import { useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useInView, useReducedMotion } from "framer-motion";
import type { Rule } from "./AlertsSection";
import { ChannelIcon, type Channel } from "./ChannelIcon";

const On = ({ channel, children }: { channel: Channel; children: ReactNode }) => (
  <span className="ac-on"><ChannelIcon channel={channel} size={12} />{children}</span>
);

type Step =
  | { who: "you"; text: ReactNode }
  | { who: "agent"; text: ReactNode; rules?: Rule[]; changed?: string[] };

type Script = { label: string; steps: Step[] };

const OVERNIGHT: Rule = { id: "overnight", threshold: "11pm–7am", scope: "Same topics", channel: "Slack", destination: "#overnight" };

const SCRIPTS: Script[] = [
  {
    label: "You know what to watch",
    steps: [
      { who: "you", text: "I cover energy and shipping. Alert me on Hormuz, Red Sea and Suez. Malacca can wait for a 7am digest. Send to #energy-desk on Slack, and #overnight from 11pm to 7am." },
      {
        who: "agent",
        text: <>Done. Alerts go to <On channel="Slack">#energy-desk</On>, and <On channel="Slack">#overnight</On> from 11pm to 7am. Heads-up: I read GDELT, which updates every 15 minutes, and my summaries come from headlines. Every alert links to its sources.</>,
        rules: [
          { id: "a-alerts", threshold: "Any spike", scope: "Hormuz, Red Sea, Suez", channel: "Slack", destination: "#energy-desk" },
          { id: "a-digest", threshold: "Digest 7:00", scope: "Malacca", channel: "Slack", destination: "#energy-desk" },
          OVERNIGHT,
        ],
        changed: ["a-alerts", "a-digest", "overnight"],
      },
      { who: "you", text: "Actually, alert me on Malacca too." },
      {
        who: "agent",
        text: <>Done. All four are live on <On channel="Slack">#energy-desk</On>, same overnight hours.</>,
        rules: [
          { id: "a-alerts", threshold: "Any spike", scope: "Hormuz, Red Sea, Suez, Malacca", channel: "Slack", destination: "#energy-desk" },
          OVERNIGHT,
        ],
        changed: ["a-alerts"],
      },
      { who: "you", text: "And email me a weekly summary on Fridays." },
      {
        who: "agent",
        text: <>Done. A weekly report for all four goes to <On channel="Email">your inbox</On> every Friday at 8:00.</>,
        rules: [
          { id: "a-alerts", threshold: "Any spike", scope: "Hormuz, Red Sea, Suez, Malacca", channel: "Slack", destination: "#energy-desk" },
          { id: "a-weekly", threshold: "Weekly · Fri", scope: "All four", channel: "Email", destination: "Your inbox" },
        ],
        changed: ["a-weekly"],
      },
    ],
  },
  {
    label: "You're not sure where to start",
    steps: [
      { who: "you", text: "I just joined the energy desk. Not sure what to keep an eye on." },
      {
        who: "agent",
        text: (
          <>
            Here's what spiked in energy coverage over the past week:
            <ol className="ac-list">
              <li>Red Sea shipping: 140 articles, mostly rewrites of 3 wire reports</li>
              <li>Strait of Hormuz: 64 articles, still growing</li>
              <li>Qatar LNG: 9 articles, small but steady</li>
            </ol>
            Want updates on any of these?
          </>
        ),
      },
      { who: "you", text: "2 and 3. Nothing too noisy." },
      {
        who: "agent",
        text: (
          <>
            I'll put both in a 7am digest. Where should it go?
            <span className="ac-apps">
              {(["Slack", "Discord", "Telegram", "Email"] as Channel[]).map((c) => (
                <span key={c} className="ac-app"><ChannelIcon channel={c} size={13} />{c}</span>
              ))}
            </span>
          </>
        ),
      },
      { who: "you", text: "Discord, #energy-desk." },
      {
        who: "agent",
        text: <>Done. Your digest goes to <On channel="Discord">#energy-desk</On> at 7:00. Change it anytime. Heads-up: I only see what gets covered in the news, so a quiet topic isn't always a quiet story.</>,
        rules: [{ id: "b-digest", threshold: "Digest 7:00", scope: "Strait of Hormuz, Qatar LNG", channel: "Discord", destination: "#energy-desk" }],
        changed: ["b-digest"],
      },
    ],
  },
];

const GAP = 700;
const TYPING = 650;
const HIGHLIGHT = 1400;
const HOLD = 3500;
const FADE = 400;

type Props = { compact?: boolean; onRules?: (rules: Rule[], lit: string[]) => void };

export function AgentSection({ compact = false, onRules }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { amount: 0.35 });
  const reduced = useReducedMotion() ?? false;
  const [script, setScript] = useState(0);
  const [shown, setShown] = useState(0);
  const [typing, setTyping] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const push = useRef(onRules);
  push.current = onRules;

  useEffect(() => {
    const emit = (rules: Rule[], lit: string[]) => push.current?.(rules, lit);
    if (reduced) {
      const steps = SCRIPTS[0].steps;
      setScript(0);
      setShown(steps.length);
      setTyping(false);
      setLeaving(false);
      const last = [...steps].reverse().find((s) => s.who === "agent" && s.rules);
      emit(last && last.who === "agent" ? last.rules ?? [] : [], []);
      return;
    }
    if (!inView) return;

    const timers: number[] = [];
    const at = (ms: number, fn: () => void) => timers.push(window.setTimeout(fn, ms));
    const play = (index: number) => {
      const { steps } = SCRIPTS[index];
      setScript(index);
      setShown(0);
      setTyping(false);
      setLeaving(false);
      emit([], []);
      let t = 300;
      steps.forEach((step, i) => {
        if (step.who === "agent") {
          at(t, () => setTyping(true));
          t += TYPING;
        }
        at(t, () => {
          setTyping(false);
          setShown(i + 1);
        });
        if (step.who === "agent" && step.rules) {
          const { rules, changed = [] } = step;
          at(t + 250, () => emit(rules, changed));
          at(t + 250 + HIGHLIGHT, () => emit(rules, []));
        }
        t += GAP;
      });
      t += HOLD;
      at(t, () => setLeaving(true));
      at(t + FADE, () => play((index + 1) % SCRIPTS.length));
    };
    play(script);
    return () => timers.forEach(window.clearTimeout);
    // Restart from the current script whenever the section re-enters view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inView, reduced]);

  // Keep the newest message in view so nobody has to scroll to follow along.
  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    if (shown === 0) node.scrollTop = 0;
    else node.scrollTo({ top: node.scrollHeight, behavior: reduced ? "auto" : "smooth" });
  }, [shown, typing, script, reduced]);

  const { label, steps } = SCRIPTS[script];
  const enter = reduced ? false : { opacity: 0, y: 6 };

  return (
    <section className={compact ? "feature feature-agent" : "agent"} aria-labelledby="agent-heading">
      <div className="feature-copy">
        <p className="tag">Fig. 2 · Agent</p>
        <h3 id="agent-heading">Meet the MarketAtlas agent</h3>
        <p>Tell it what you cover, or ask where to start. It sets up your alerts as you talk.</p>
      </div>
      <div className="transcript" ref={ref}>
        <p className="sr">
          Example conversations. In the first, a user asks for alerts on Hormuz, Red Sea and Suez with Malacca in a 7am digest, then moves Malacca to alerts. In the second, a new energy desk member asks what to follow, MarketAtlas lists three topics that spiked in coverage, and the user picks Strait of Hormuz and Qatar LNG for a 7am digest on Discord.
        </p>
        <div className="ac-scroll" ref={scroller}>
        <motion.div
          aria-hidden="true"
          animate={{ opacity: leaving ? 0 : 1 }}
          transition={{ duration: reduced ? 0 : FADE / 1000 }}
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.p key={label} className="ac-label" initial={enter} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.3 }}>
              {label}
            </motion.p>
          </AnimatePresence>
          <ol className="ac-chat">
            {steps.slice(0, shown).map((step, i) => (
              <motion.li
                key={`${script}-${i}`}
                className={step.who === "you" ? "ac-msg ac-you" : "ac-msg ac-agent"}
                initial={enter}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.3, ease: "easeOut" }}
              >
                <span className="ac-who">{step.who === "you" ? "You" : "MarketAtlas"}</span>
                <div className="ac-text">{step.text}</div>
              </motion.li>
            ))}
            {typing && (
              <li className="ac-msg ac-agent">
                <span className="ac-who">MarketAtlas</span>
                <span className="ac-typing"><i /><i /><i /></span>
              </li>
            )}
          </ol>
        </motion.div>
        </div>
        <p className="ac-foot">Example conversations. Numbers are illustrative.</p>
      </div>
    </section>
  );
}
