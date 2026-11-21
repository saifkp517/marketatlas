import { useId, useState, useSyncExternalStore, type FormEvent } from "react";

type Status = "idle" | "invalid" | "submitting" | "joined" | "duplicate" | "error";

const ENDPOINT = import.meta.env.VITE_WAITLIST_URL ?? "/api/waitlist";
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const ROLES = ["Analyst", "Journalist", "Researcher", "Other"] as const;
type Role = (typeof ROLES)[number];

async function join(email: string, role: Role | null): Promise<"joined" | "duplicate"> {
  const response = await fetch(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, role }),
  });
  if (response.status === 409) return "duplicate";
  if (!response.ok) throw new Error(`Waitlist request failed: ${response.status}`);
  return "joined";
}

// Shared across every WaitlistForm on the page: signing up in one shows success in all.
type Result = "joined" | "duplicate" | null;
let result: Result = null;
const listeners = new Set<() => void>();
const setResult = (next: Result) => {
  result = next;
  listeners.forEach((listener) => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const useResult = () => useSyncExternalStore(subscribe, () => result);

export function WaitlistForm() {
  const shared = useResult();
  const id = useId();
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [role, setRole] = useState<Role | null>(null);

  const send = async () => {
    if (!EMAIL.test(email.trim())) {
      setStatus("invalid");
      return;
    }
    setStatus("submitting");
    try {
      const outcome = await join(email.trim(), role);
      setStatus(outcome);
      setResult(outcome);
    } catch {
      setStatus("error");
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send();
  };

  const outcome = shared ?? (status === "joined" || status === "duplicate" ? status : null);
  const done = outcome !== null;
  const submitting = status === "submitting";

  return (
    <div className="waitlist">
      <form className={done ? "join is-done" : "join"} onSubmit={submit} noValidate aria-hidden={done}>
        <fieldset className="join-fields" disabled={done}>
        <div className="join-row">
          <label className="sr" htmlFor={`${id}-email`}>Email</label>
          <input
            id={`${id}-email`}
            type="email"
            placeholder="you@newsroom.com"
            autoComplete="email"
            value={email}
            aria-invalid={status === "invalid"}
            aria-describedby={`${id}-message`}
            onChange={(event) => {
              setEmail(event.target.value);
              if (status === "invalid") setStatus("idle");
            }}
          />
          <button type="submit" disabled={submitting} aria-busy={submitting}>
            {submitting ? "Joining…" : "Join the waitlist"}
          </button>
        </div>
        <div className="roles" role="radiogroup" aria-labelledby={`${id}-roles`}>
          <span className="roles-label" id={`${id}-roles`}>I'm a</span>
          {ROLES.map((option) => (
            <label key={option} className="chip">
              <input
                type="radio"
                name={`${id}-role`}
                value={option}
                checked={role === option}
                onChange={() => setRole(option)}
                onClick={() => { if (role === option) setRole(null); }}
              />
              <span>{option}</span>
            </label>
          ))}
        </div>
        <p className="join-message" id={`${id}-message`} role="alert">
          {status === "invalid" && "Enter a valid email address."}
          {status === "error" && (
            <>
              Something went wrong.{" "}
              <button type="button" className="retry" onClick={() => void send()}>Try again</button>
            </>
          )}
        </p>
        </fieldset>
      </form>
      {done && (
        <p className="joined" role="status">
          {outcome === "duplicate" ? "You're already on the list." : "You're on the list. We'll email you when early access opens."}
        </p>
      )}
    </div>
  );
}
