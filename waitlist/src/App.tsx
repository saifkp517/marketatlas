import { useState, type FormEvent } from "react";
import { Seismograph } from "./seismograph/Seismograph";

export function App() {
  const [email, setEmail] = useState("");
  const [joined, setJoined] = useState(false);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return;
    setJoined(true);
  };

  return (
    <div className="page">
      <header className="nav">
        <a className="brand" href="/">MarketAtlas</a>
        <nav className="links" aria-label="Main">
          <a href="#product">Product</a>
          <span aria-hidden="true">·</span>
          <a href="#use-cases">Use cases</a>
          <span aria-hidden="true">·</span>
          <a href="#pricing">Pricing</a>
        </nav>
        <a className="ghost" href="#waitlist">Join waitlist</a>
      </header>

      <main className="hero">
        <section className="copy" id="waitlist">
          <p className="eyebrow">Built on GDELT · 100+ languages</p>
          <h1>
            Watch the world's news,
            <br />
            <span>by place and theme.</span>
          </h1>
          <p className="lede">Track any region and theme. Get alerted the moment coverage spikes, in Slack, Discord, Telegram or email.</p>
          {joined ? (
            <p className="joined" role="status">You're on the list. We'll write to {email} when your seat opens.</p>
          ) : (
            <form className="join" onSubmit={submit}>
              <label className="sr" htmlFor="email">Email</label>
              <input id="email" type="email" required placeholder="you@newsroom.com" autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} />
              <button type="submit">Join the waitlist</button>
            </form>
          )}
        </section>
        <section className="figure">
          <Seismograph />
        </section>
      </main>
    </div>
  );
}
