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
    <div className="features" role="region" aria-label="What you get">
      <Reveal className="feature-slot">
        <AgentSection compact onRules={onRules} />
      </Reveal>
      <Reveal className="feature-slot" delay={0.12}>
        <AlertsSection compact added={added} lit={lit} />
      </Reveal>
    </div>
  );
}
