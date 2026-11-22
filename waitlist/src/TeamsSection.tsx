import type { ReactNode } from "react";
import { motion, useReducedMotion, type Variants } from "framer-motion";
import { Reveal } from "./Reveal";

type Entry = { time: string; who: string | "alert"; event: ReactNode };

const ENTRIES: Entry[] = [
  {
    time: "09:42",
    who: "PR",
    event: <><b>Priya</b> generated a report <span className="muted">· Gulf Energy, last 30 days</span></>,
  },
  {
    time: "09:15",
    who: "alert",
    event: <><b>Alert fired</b> <span className="muted">· Strait of Hormuz <span className="mono">z 4.2</span> → #energy-desk</span></>,
  },
  {
    time: "Yesterday",
    who: "JM",
    event: <><b>James</b> joined the workspace <span className="muted">· invited by Saif</span></>,
  },
  {
    time: "Yesterday",
    who: "SA",
    event: <><b>Saif</b> changed the alert rule <span className="muted">· Red Sea <span className="mono">&gt; 2σ</span></span></>,
  },
];

// Gap between each piece revealing, in seconds (matches the alerts section).
const STEP = 0.2;

function Avatar({ initials }: { initials: string }) {
  return <span className="avatar" aria-hidden="true">{initials}</span>;
}

function AlertMark() {
  return (
    <span className="avatar avatar-alert" aria-hidden="true">
      <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" focusable="false">
        <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z" />
      </svg>
    </span>
  );
}

type Props = { compact?: boolean };

export function TeamsSection({ compact = false }: Props) {
  const entries = compact ? ENTRIES.slice(0, 3) : ENTRIES;
  const reduced = useReducedMotion();

  const list: Variants = {
    hidden: {},
    shown: { transition: { delayChildren: STEP * 2, staggerChildren: STEP } },
  };
  const row: Variants = {
    hidden: { opacity: 0, y: 8 },
    shown: { opacity: 1, y: 0, transition: { duration: 0.4, ease: "easeOut" } },
  };

  return (
    <section className={compact ? "feature feature-teams" : "teams"} aria-labelledby="teams-heading">
      {compact ? (
        <div className="feature-copy">
          <h3 id="teams-heading">Built for the whole desk</h3>
          <p>Shared workspaces. See who ran which report and which alerts fired.</p>
        </div>
      ) : (
        <div className="teams-copy">
          <Reveal>
            <h2 id="teams-heading">Built for the whole desk.</h2>
          </Reveal>
          <Reveal delay={STEP}>
            <p className="section-line">Shared workspaces. Invite your team, and see who generated which report and which alerts fired.</p>
          </Reveal>
        </div>
      )}

      <div className="activity">
        <div className="activity-head">
          <p className="activity-title">ACTIVITY · Saif's workspace</p>
          <span className="avatar-stack" aria-hidden="true">
            <Avatar initials="SA" />
            <Avatar initials="PR" />
            <Avatar initials="JM" />
            <span className="avatar-more">+2</span>
          </span>
        </div>
        <motion.ul
          className="activity-list"
          aria-label="Example workspace activity"
          variants={reduced ? undefined : list}
          initial={reduced ? false : "hidden"}
          whileInView={reduced ? undefined : "shown"}
          viewport={{ once: true, amount: 0.2 }}
        >
          {entries.map((entry, index) => (
            <motion.li
              key={index}
              className={entry.who === "alert" ? "activity-row activity-alert" : "activity-row"}
              variants={reduced ? undefined : row}
            >
              <span className="activity-time">{entry.time}</span>
              {entry.who === "alert" ? <AlertMark /> : <Avatar initials={entry.who} />}
              <span className="activity-event">{entry.event}</span>
            </motion.li>
          ))}
        </motion.ul>
      </div>
    </section>
  );
}
