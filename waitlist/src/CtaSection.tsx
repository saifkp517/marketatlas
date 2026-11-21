import { Reveal } from "./Reveal";
import { WaitlistForm } from "./WaitlistForm";

const STEP = 0.2;

export function CtaSection() {
  return (
    <section className="cta" aria-labelledby="cta-heading">
      <Reveal>
        <p className="cta-eyebrow">EARLY ACCESS · FREE DURING BETA</p>
        <h2 className="cta-title" id="cta-heading">Be there when the story breaks.</h2>
      </Reveal>
      <Reveal delay={STEP}>
        <p className="cta-line">Unlimited projects and generous agent usage for early members.</p>
      </Reveal>
      <Reveal delay={STEP * 2} className="cta-form">
        <WaitlistForm />
      </Reveal>
    </section>
  );
}
