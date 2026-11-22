import { Seismograph } from "./seismograph/Seismograph";
import { WaitlistForm } from "./WaitlistForm";
import { FeaturesSection } from "./FeaturesSection";
import { ClosingSection } from "./ClosingSection";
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
            <span className="h1-line">See which stories</span>
            <br />
            <span className="h1-line h1-muted">are building on your beat.</span>
          </h1>
          <p className="lede">MarketAtlas groups thousands of articles into distinct stories, so one wire report syndicated 40 times counts once. Each is ranked by how fast it's spreading, how fresh it is, and how many outlets are on it.
            <span className="lede-punch">Three stories that matter, not 200 links.</span>
          </p>
          <WaitlistForm />
          <p className="form-note">Free during beta. Your watchlists and alert history are yours. Export them anytime. If MarketAtlas ever shuts down, you'll get 30 days' notice.</p>
        </section>
        <section className="figure">
          <Seismograph />
        </section>
      </main>
      </div>
      <FeaturesSection />
      <ClosingSection />
      <footer className="footer">
        <span>© 2026 MarketAtlas</span>
        <span>Built on GDELT</span>
      </footer>
    </div>
  );
}
