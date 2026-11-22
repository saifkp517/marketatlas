import { useEffect, useId, useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

const ENDPOINT = import.meta.env.VITE_WAITLIST_URL ?? "/api/waitlist";

export const ROLES = ["Analyst", "Journalist", "Researcher", "Other"] as const;
export type Role = (typeof ROLES)[number];

// Keep in sync with WAITLIST_INTERESTS in source/src/waitlist/waitlist.controller.ts (sent lowercased).
const INTERESTS = ["Geopolitics", "Business", "Tech", "Climate", "Energy", "Health", "Sports", "Culture"];
const LABELS = ["Joined", "Role", "Name", "Interests"];

// Step numbers match the progress labels: 1 Joined (done on open), 2 Role, 3 Name, 4 Interests, 5 Done.
type Step = 2 | 3 | 4 | 5;

type Answers = {
  role: Role | null;
  role_other: string | null;
  name: string | null;
  interests: string[] | null;
  note: string | null;
};

type Patch = Partial<Answers> & { onboarding_step_reached?: number; onboarding_closed?: true };

/** Updates the signup record (matched by email). Fire-and-forget: the email is already saved. */
function saveAnswers(email: string, token: string | null, patch: Patch) {
  void fetch(ENDPOINT, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, token, ...patch }),
  }).catch(() => {});
}

const clean = (value: string) => value.trim() || null;

/** One step's content. On mount it focuses its first field or chip. */
function StepPane({ children, ...motionProps }: { children: ReactNode } & ComponentProps<typeof motion.div>) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>("input, button:not(.link)")?.focus();
  }, []);
  return <motion.div ref={ref} {...motionProps}>{children}</motion.div>;
}

type Props = { email: string; token: string | null; open: boolean; onClose: () => void };

export function OnboardingModal({ email, token, open, onClose }: Props) {
  const id = useId();
  const reduced = useReducedMotion();
  const dialog = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState<Step>(2);
  const [direction, setDirection] = useState(1);
  const [answers, setAnswers] = useState<Answers>({ role: null, role_other: null, name: null, interests: null, note: null });
  const [otherText, setOtherText] = useState("");
  const [otherOpen, setOtherOpen] = useState(false);
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const closedSent = useRef(false);

  // `shown` drives the enter/exit animation; the native dialog closes once the exit finishes.
  const [shown, setShown] = useState(false);
  const [sheet, setSheet] = useState(false);

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open && !node.open) {
      setSheet(window.matchMedia("(max-width: 640px)").matches);
      node.showModal();
      setShown(true);
    }
    if (!open && node.open) setShown(false);
  }, [open]);

  // Closing (or finishing) ends onboarding; the backend then sends the welcome email.
  const requestClose = () => {
    if (!closedSent.current) {
      closedSent.current = true;
      saveAnswers(email, token, { onboarding_closed: true });
    }
    setShown(false);
  };
  const finishClose = () => {
    dialog.current?.close();
    onClose();
  };

  const ease = [0.22, 1, 0.36, 1] as const;
  const cardMotion = reduced
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0.12 } }
    : sheet
      ? { initial: { y: "100%" }, animate: { y: 0 }, exit: { y: "100%" }, transition: { duration: 0.38, ease } }
      : {
          initial: { opacity: 0, y: 14, scale: 0.985 },
          animate: { opacity: 1, y: 0, scale: 1 },
          exit: { opacity: 0, y: 8, scale: 0.99 },
          transition: { duration: 0.32, ease },
        };


  const go = (next: Step, patch?: Partial<Answers>) => {
    const reached = Math.min(next, 5) - 1;
    if (next > step) saveAnswers(email, token, { ...patch, onboarding_step_reached: reached });
    if (patch) setAnswers((current) => ({ ...current, ...patch }));
    setDirection(next > step ? 1 : -1);
    setStep(next);
  };

  const pickRole = (role: Role) => {
    if (role === "Other") {
      setAnswers((current) => ({ ...current, role }));
      setOtherOpen(true);
      return;
    }
    setOtherOpen(false);
    go(3, { role, role_other: null });
  };

  const submitOther = (event: FormEvent) => {
    event.preventDefault();
    go(3, { role: "Other", role_other: clean(otherText) });
  };

  const submitName = (event: FormEvent) => {
    event.preventDefault();
    go(4, { name: clean(name) });
  };

  const toggleInterest = (interest: string) =>
    setPicked((current) => (current.includes(interest) ? current.filter((i) => i !== interest) : [...current, interest]));

  const submitInterests = (event: FormEvent) => {
    event.preventDefault();
    const interests = INTERESTS.filter((i) => picked.includes(i)).map((i) => i.toLowerCase());
    go(5, { interests: interests.length ? interests : null, note: clean(note) });
  };

  const completed = step - 1; // steps done out of 4
  const progress = (completed / 4) * 100;
  const done = step === 5;
  const status = done ? "Onboarding complete" : `Step ${step} of 4: ${LABELS[step - 1]}`;

  const skip = (next: Step) => (
    <button type="button" className="link" onClick={() => go(next)}>Skip</button>
  );
  const back = (previous: Step) => (
    <button type="button" className="link" onClick={() => go(previous)}>Back</button>
  );

  let content: ReactNode;
  if (step === 2) {
    content = (
      <>
        <p className="ob-question" id={`${id}-q`}>Which best describes you?</p>
        <div className="roles ob-roles" role="radiogroup" aria-labelledby={`${id}-q`}>
          {ROLES.map((option) => (
            <label key={option} className="chip">
              <input
                type="radio"
                name={`${id}-role`}
                value={option}
                checked={answers.role === option}
                onChange={() => pickRole(option)}
                onClick={() => { if (answers.role === option) pickRole(option); }}
              />
              <span>{option}</span>
            </label>
          ))}
        </div>
        {otherOpen && (
          <form className="ob-row" onSubmit={submitOther}>
            <label className="sr" htmlFor={`${id}-other`}>Your role</label>
            <input id={`${id}-other`} className="ob-input" autoFocus placeholder="e.g. Policy advisor" value={otherText} onChange={(event) => setOtherText(event.target.value)} />
            <button type="submit" className="ob-next">Next</button>
          </form>
        )}
        <div className="ob-links">{skip(3)}</div>
      </>
    );
  } else if (step === 3) {
    content = (
      <form onSubmit={submitName}>
        <label className="ob-question" htmlFor={`${id}-name`}>What should we call you?</label>
        <div className="ob-row">
          <input id={`${id}-name`} className="ob-input" autoComplete="given-name" placeholder="Your name" value={name} onChange={(event) => setName(event.target.value)} />
          <button type="submit" className="ob-next">Next</button>
        </div>
        <div className="ob-links">{back(2)}{skip(4)}</div>
      </form>
    );
  } else if (step === 4) {
    content = (
      <form onSubmit={submitInterests}>
        <p className="ob-question" id={`${id}-interests`}>What news do you follow?</p>
        <div className="ob-examples" role="group" aria-labelledby={`${id}-interests`}>
          {INTERESTS.map((interest) => {
            const on = picked.includes(interest);
            return (
              <button
                key={interest}
                type="button"
                className={on ? "ob-example is-on" : "ob-example"}
                aria-pressed={on}
                onClick={() => toggleInterest(interest)}
              >
                {interest}
              </button>
            );
          })}
        </div>
        <label className="ob-question ob-note-label" htmlFor={`${id}-note`}>
          Anything you'd want MarketAtlas to do? <span className="ob-optional">Optional</span>
        </label>
        <textarea
          id={`${id}-note`}
          className="ob-input ob-note"
          rows={3}
          maxLength={1000}
          placeholder="A feature, a frustration, anything"
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
        <div className="ob-actions">
          <button type="submit" className="ob-next">Finish</button>
        </div>
        <div className="ob-links">{back(3)}{skip(5)}</div>
      </form>
    );
  } else {
    const who = answers.name ? `You're all set, ${answers.name}.` : "You're all set.";
    const what = "We've sent you a note, and we'll email you again when your spot opens.";
    content = (
      <>
        <p className="ob-done-title">{who}</p>
        <p className="ob-done-line">{what}</p>
        <button type="button" className="ob-next ob-close-btn" onClick={requestClose}>Close</button>
      </>
    );
  }

  return (
    <dialog
      ref={dialog}
      className="ob"
      aria-labelledby={`${id}-title`}
      onCancel={(event) => { event.preventDefault(); requestClose(); }}
    >
      <AnimatePresence onExitComplete={finishClose}>
        {shown && (
          <motion.div
            key="backdrop"
            className="ob-backdrop"
            onClick={requestClose}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduced ? 0.12 : 0.25 }}
          />
        )}
        {shown && (
          <motion.div key="card" className="ob-card" {...cardMotion}>
            <div
              className="ob-bar"
              role="progressbar"
              aria-label="Onboarding progress"
              aria-valuemin={0}
              aria-valuemax={4}
              aria-valuenow={completed}
              aria-valuetext={`${completed} of 4 steps complete`}
            >
              <motion.span
                initial={false}
                animate={{ width: `${progress}%` }}
                transition={{ duration: 0.4, ease: "easeOut" }}
              />
            </div>
            <ol className="ob-steps" aria-hidden="true">
              {LABELS.map((label, index) => {
                const complete = index < completed;
                return (
                  <li key={label} className={complete ? "is-done" : index === completed ? "is-current" : undefined}>
                    {complete ? "✓ " : ""}{String(index + 1).padStart(2, "0")} {label.toUpperCase()}
                  </li>
                );
              })}
            </ol>

            <button type="button" className="ob-x" aria-label="Close" onClick={requestClose}>×</button>

            <h2 className="ob-title" id={`${id}-title`}>You're on the list. Help us build it for you.</h2>
            <p className="sr" aria-live="polite">{status}</p>

            <div className="ob-body">
              <AnimatePresence mode="wait" initial={false} custom={direction}>
                <StepPane
                  key={step}
                  initial={reduced ? { opacity: 0 } : { opacity: 0, x: 10 * direction }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={reduced ? { opacity: 0 } : { opacity: 0, x: -10 * direction, transition: { duration: 0.14, ease: "easeIn" } }}
                  transition={{ duration: reduced ? 0.1 : 0.2, ease }}
                >
                  {content}
                </StepPane>
              </AnimatePresence>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </dialog>
  );
}
