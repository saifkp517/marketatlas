import { useEffect, useRef, useState } from "react";
import { motion, useInView, useReducedMotion } from "framer-motion";
import { ChannelIcon, type Channel } from "./ChannelIcon";
import { Reveal } from "./Reveal";

const CHANNELS: Channel[] = ["Slack", "Discord", "Telegram", "Email"];

type Rule = { threshold: string; when?: string; scope: string; channel: Channel; destination: string };

const RULES: Rule[] = [
  { when: "Coverage", threshold: "> 3σ", scope: "Strait of Hormuz", channel: "Slack", destination: "#energy-desk" },
  { when: "Coverage", threshold: "> 2σ", scope: "Red Sea · Shipping", channel: "Discord", destination: "#shipping-watch" },
  { threshold: "Any spike", scope: "Climate · Worldwide", channel: "Telegram", destination: "Climate desk" },
  { threshold: "Daily report", scope: "All zones", channel: "Email", destination: "team@newsroom.com" },
];

// Gap between each piece revealing, in seconds.
const STEP = 0.2;

// Seconds after the table scrolls into view.
const FIRE_AT = 1.4;
const HIGHLIGHT = 1.2;

type Fire = "idle" | "firing" | "settled";

export function AlertsSection() {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, amount: 0.7 });
  const reduced = useReducedMotion();
  const [fire, setFire] = useState<Fire>("idle");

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
    <section className="alerts" aria-labelledby="alerts-heading">
      <div className="alerts-copy">
        <Reveal>
          <h2 id="alerts-heading">Alerts where your team already works.</h2>
        </Reveal>
        <Reveal delay={STEP}>
          <p className="section-line">Set the rules once. Every spike goes to the right channel.</p>
        </Reveal>
        <Reveal delay={STEP * 2}>
          <ul className="channels" aria-label="Supported channels">
            {CHANNELS.map((channel) => (
              <li key={channel} className="channel">
                <ChannelIcon channel={channel} />
                <span>{channel}</span>
              </li>
            ))}
          </ul>
        </Reveal>
      </div>

      <div className="alerts-rules" ref={ref}>
        <Reveal delay={STEP * 3}>
          <div className="rules">
            <p className="rules-title">ALERT RULES · Gulf Energy</p>
            <table className="rules-table">
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Scope</th>
                  <th scope="col">Send to</th>
                </tr>
              </thead>
              <tbody>
                {RULES.map((rule, index) => {
                  const first = index === 0;
                  const state = first ? fire : "idle";
                  return (
                    <motion.tr
                      key={rule.destination}
                      className={`rule rule-${state}`}
                      initial={false}
                      animate={{ backgroundColor: state === "firing" ? "rgba(224, 160, 48, 0.08)" : "rgba(224, 160, 48, 0)" }}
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
                            fired · z 4.2 → #energy-desk
                          </motion.span>
                        )}
                      </td>
                    </motion.tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Reveal>
        <p className="rules-note">Prefer chat? Message the bot in Slack, Discord or Telegram to create, edit or delete projects.</p>
      </div>
    </section>
  );
}
