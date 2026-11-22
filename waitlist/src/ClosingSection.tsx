import { Reveal } from "./Reveal";
import { WaitlistForm } from "./WaitlistForm";

import { BUILDER_NAME, CONTACT_EMAIL } from "./site";

export function ClosingSection() {
  return (
    <section className="cta" aria-labelledby="cta-heading">
      <Reveal>
        <p className="eyebrow">Early access · Free during beta</p>
        <h2 id="cta-heading">
          <span className="h1-line">Watch your beat</span>
          <br />
          <span className="h1-line h1-muted">without watching the feed.</span>
        </h2>
      </Reveal>
      <Reveal delay={0.06}>
        <p className="lede">Join the waitlist and we'll set up your first watchlist with you on a short demo.</p>
      </Reveal>
      <Reveal delay={0.12} className="cta-form">
        <WaitlistForm />
        <p className="form-note">Your watchlists and alert history are yours. Export them anytime.</p>
        {BUILDER_NAME && CONTACT_EMAIL && (
          <p className="form-note">
            Built by {BUILDER_NAME}, independently. Questions? <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
          </p>
        )}
      </Reveal>
    </section>
  );
}
