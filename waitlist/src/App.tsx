import { Seismograph } from "./seismograph/Seismograph";
import { WaitlistForm } from "./WaitlistForm";
import { AgentSection } from "./AgentSection";
import { AlertsSection } from "./AlertsSection";
import { TeamsSection } from "./TeamsSection";
import { CtaSection } from "./CtaSection";
import { useSmoothScroll } from "./useSmoothScroll";

export function App() {
  useSmoothScroll();

  return (
    <div className="page">
      <div className="screen">
      <header className="nav">
        <a className="brand" href="/">
          <img src="/logo.png" alt="" width={28} height={28} />
          MarketAtlas
        </a>
      </header>

      <main className="hero">
        <section className="copy" id="waitlist">
          <p className="eyebrow">Built on GDELT · Free during beta</p>
          <h1>
            <span className="h1-line">Watch the world's news,</span>
            <br />
            <span className="h1-line h1-muted">by place and theme.</span>
          </h1>
          <p className="lede">Pick a region and a theme, or ask the agent where to look. Get alerted the moment coverage spikes, in Slack, Discord, Telegram or email.</p>
          <WaitlistForm />
        </section>
        <section className="figure">
          <Seismograph />
        </section>
      </main>
      </div>
      <AgentSection />
      <AlertsSection />
      <TeamsSection />
      <CtaSection />
      <footer className="footer">
        <span>© 2026 MarketAtlas</span>
        <span>Built on GDELT</span>
      </footer>
    </div>
  );
}
