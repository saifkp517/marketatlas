import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useInView, useReducedMotion } from "framer-motion";
import { ChannelIcon, type Channel } from "./ChannelIcon";
import { Reveal } from "./Reveal";

const CHANNELS: Channel[] = ["Slack", "Discord", "Telegram", "Email"];

export type Rule = { id?: string; threshold: string; when?: string; scope: string; channel: Channel; destination: string };

const RULES: Rule[] = [
  { threshold: "3× usual coverage", scope: "Strait of Hormuz", channel: "Slack", destination: "#energy-desk" },
  { threshold: "2× usual coverage", scope: "Red Sea · Shipping", channel: "Discord", destination: "#shipping-watch" },
  { threshold: "Any spike", scope: "Climate · Worldwide", channel: "Telegram", destination: "Climate desk" },
  { threshold: "Daily report", scope: "All zones", channel: "Email", destination: "team@newsroom.com" },
];

// Gap between each piece revealing, in seconds.
const STEP = 0.2;

// Seconds after the table scrolls into view.
const FIRE_AT = 1.4;
const HIGHLIGHT = 1.2;

type Fire = "idle" | "firing" | "settled";

type Props = { compact?: boolean; added?: Rule[]; lit?: string[] };

export function AlertsSection({ compact = false, added = [], lit = [] }: Props) {
  // Compact card: three rows max so the table fits its card. Agent-added rules replace the tail.
  const rules = compact ? [RULES[0], ...added, ...RULES.slice(1)].slice(0, 3) : [...RULES, ...added];
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, amount: 0.7 });
  const reduced = useReducedMotion();
  const [fire, setFire] = useState<Fire>("idle");
  const scroller = useRef<HTMLDivElement>(null);

  // New rules from the agent land at the bottom; bring them into view.
  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const id = window.setTimeout(() => node.scrollTo({ top: added.length ? node.scrollHeight : 0, behavior: reduced ? "auto" : "smooth" }), 50);
    return () => window.clearTimeout(id);
  }, [added, reduced]);

  useEffect(() => {
    if (!inView) return;
    if (reduced) {
      setFire("settled");
      return;
    }
    const start = window.setTimeout(() => setFire("firing"), FIRE_AT * 1000);
    const settle = window.setTimeout(() => setFire("settled"), (FIRE_AT + HIGHLIGHT) * 1000);
    return () => {
      window.clearTimeout(start);
      window.clearTimeout(settle);
    };
  }, [inView, reduced]);

  return (
    <section className={compact ? "feature feature-alerts" : "alerts"} aria-labelledby="alerts-heading">
      <div className={compact ? "feature-copy" : "alerts-copy"}>
        {compact ? (
          <>
            <p className="tag">Fig. 3 · Alerts</p>
            <h3 id="alerts-heading">Alerts where you work</h3>
            <p>Every spike goes straight to Slack, Discord, Telegram or email.</p>
          </>
        ) : (
          <>
            <Reveal>
              <h2 id="alerts-heading">Alerts where your team already works.</h2>
            </Reveal>
            <Reveal delay={STEP}>
              <p className="section-line">Set the rules once. Every spike goes to the right channel.</p>
            </Reveal>
          </>
        )}
        <Reveal delay={compact ? 0 : STEP * 2}>
          <ul className="channels" aria-label="Supported channels">
            {CHANNELS.map((channel) => (
              <li key={channel} className="channel">
                <ChannelIcon channel={channel} size={compact ? 16 : 20} />
                <span>{channel}</span>
              </li>
            ))}
          </ul>
        </Reveal>
      </div>

      <div className="alerts-rules" ref={ref}>
        <Reveal delay={compact ? STEP : STEP * 3}>
          <div className="rules">
            <p className="rules-title">Alert rules · Gulf Energy</p>
            <div className="rules-scroll" ref={scroller}>
            <table className="rules-table">
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Scope</th>
                  <th scope="col">Send to</th>
                </tr>
              </thead>
              <tbody>
                <AnimatePresence initial={false}>
                {rules.map((rule, index) => {
                  const first = index === 0;
                  const state = first ? fire : "idle";
                  const on = state === "firing" || (rule.id !== undefined && lit.includes(rule.id));
                  return (
                    <motion.tr
                      key={rule.id ?? rule.destination}
                      className={`rule rule-${state}`}
                      initial={reduced ? false : { opacity: 0 }}
                      animate={{ opacity: 1, backgroundColor: on ? "rgba(224, 160, 48, 0.08)" : "rgba(224, 160, 48, 0)" }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: reduced ? 0 : 0.3 }}
                    >
                      <td data-label="When">
                        {rule.when && <>{rule.when} </>}
                        <span className={rule.when ? "mono" : undefined}>{rule.threshold}</span>
                      </td>
                      <td data-label="Scope">{rule.scope}</td>
                      <td data-label="Send to">
                        <span className="destination">
                          <ChannelIcon channel={rule.channel} size={14} />
                          <span className="sr">{rule.channel}: </span>
                          {rule.destination}
                        </span>
                        {first && (
                          <motion.span
                            className="fired"
                            initial={false}
                            animate={{ opacity: fire === "idle" ? 0 : 1, color: fire === "firing" ? "#e0a030" : "#6b6e74" }}
                            transition={{ duration: reduced ? 0 : 0.3 }}
                            aria-hidden={fire === "idle"}
                          >
                            fired · 4.2× usual → #energy-desk
                          </motion.span>
                        )}
                      </td>
                    </motion.tr>
                  );
                })}
                </AnimatePresence>
              </tbody>
            </table>
            </div>
          </div>
        </Reveal>
        <p className="rules-note">Prefer chat? Message the bot in Slack, Discord or Telegram to create, edit or delete projects.</p>
      </div>
    </section>
  );
}
