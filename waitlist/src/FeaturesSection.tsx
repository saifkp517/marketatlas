import { useCallback, useState } from "react";
import { AgentSection } from "./AgentSection";
import { AlertsSection, type Rule } from "./AlertsSection";
import { Reveal } from "./Reveal";

export function FeaturesSection() {
  // Rules the agent chat sets up are appended to the alert rules table.
  const [added, setAdded] = useState<Rule[]>([]);
  const [lit, setLit] = useState<string[]>([]);
  const onRules = useCallback((rules: Rule[], changed: string[]) => {
    setAdded(rules);
    setLit(changed);
  }, []);

  return (
    <div className="features" role="region" aria-labelledby="features-heading">
      <Reveal className="section-head">
        <p className="eyebrow">What you get</p>
        <h2 id="features-heading">
          <span className="h1-line">Set it up by talking.</span>
          <br />
          <span className="h1-line h1-muted">Get alerts where you work.</span>
        </h2>
        <p className="lede">Tell the agent what you cover and it writes the alert rules for you. Spikes go straight to Slack, Discord, Telegram or email.</p>
      </Reveal>
      <Reveal className="feature-slot">
        <AgentSection compact onRules={onRules} />
      </Reveal>
      <Reveal className="feature-slot" delay={0.12}>
        <AlertsSection compact added={added} lit={lit} />
      </Reveal>
    </div>
  );
}
