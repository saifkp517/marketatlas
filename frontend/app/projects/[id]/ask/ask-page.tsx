"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { CheckNote, Cited, Empty, SectionLabel } from "@/components/intel";
import { api } from "@/lib/auth-client";
import { dayLabel, intelPath, timeLabel, useIntel, type Answer, type Storyline } from "@/lib/intel";
import { input, mono, solid } from "@/lib/ui";
import { ProjectFrame, type ProjectContext } from "../project-frame";

export function AskPage() {
  return <ProjectFrame>{(ctx) => <Ask {...ctx} />}</ProjectFrame>;
}

const MAX = 500;

// Questions about what changed in a storyline. The answer is written from two saved daily
// rows, so it can only say what those rows hold; every sentence links its headlines.
function Ask({ orgId, project, base }: ProjectContext) {
  const answers = useIntel<Answer[]>(orgId, `/projects/${project.id}/answers`);
  const lines = useIntel<Storyline[]>(orgId, `/projects/${project.id}/storylines`);
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [latest, setLatest] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const q = question.trim();
    if (!q || pending) return;
    setPending(true);
    setError(null);
    const { error } = await api<Answer>(`${intelPath(orgId, project.id)}/ask`, {
      method: "POST",
      body: { question: q },
    });
    setPending(false);
    if (error) return setError(error.message);
    setQuestion("");
    setLatest(q);
    await answers.reload();
  }

  // Ready-made questions from the busiest storylines, asked since each one's first incident.
  const examples = (lines.data ?? [])
    .slice(0, 3)
    .map((l) => `What is new on ${l.title}${l.firstSeen ? ` since ${dayLabel(l.firstSeen, false)}` : ""}?`);

  return (
    <div className="max-w-[760px]">
      <form onSubmit={submit}>
        <label htmlFor="question" className="mb-2 block text-[14px] text-fg-2">
          Ask about a storyline
        </label>
        <div className="flex flex-col gap-3 sm:flex-row">
          <input
            id="question"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            maxLength={MAX}
            placeholder="What is new on the US blockade since 26 Nov?"
            aria-invalid={!!error}
            aria-describedby={error ? "question-error" : undefined}
            disabled={pending}
            className={input}
          />
          <button type="submit" className={`${solid} sm:w-[104px]`} disabled={pending || !question.trim()}>
            {pending ? <Spinner /> : "Ask"}
          </button>
        </div>
        {error && (
          <p id="question-error" role="alert" className="mt-2 text-[13px] text-danger">
            {error}
          </p>
        )}
        {pending ? (
          <p role="status" className="mt-3 text-[13px] text-fg-3">
            Reading the saved daily rows and writing the answer. This takes up to a minute.
          </p>
        ) : (
          examples.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {examples.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => setQuestion(q)}
                  className="border border-line px-2.5 py-1 text-left text-[12px] text-fg-3 transition-colors hover:border-line-strong hover:text-fg"
                >
                  {q}
                </button>
              ))}
            </div>
          )
        )}
      </form>

      <section className="mt-12">
        <SectionLabel>Answers</SectionLabel>
        {answers.error ? (
          <p role="alert" className="text-[13px] text-danger">
            {answers.error}
          </p>
        ) : !answers.data ? null : !answers.data.length ? (
          <Empty>No questions yet. Answers say what changed between two saved days, with the headlines.</Empty>
        ) : (
          <ul className="divide-y divide-line border-y border-line">
            {answers.data.map((a, i) => (
              <AnswerItem key={a.id} a={a} base={base} fresh={i === 0 && a.question === latest} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

const OUTCOME: Record<Answer["outcome"], string> = {
  answered: "",
  no_storyline: "No matching storyline",
  no_history: "No saved day to compare with",
  no_change: "No change",
};

function AnswerItem({ a, base, fresh }: { a: Answer; base: string; fresh: boolean }) {
  return (
    <li
      className={`border-l-2 py-5 pr-2 pl-3 transition-colors duration-1000 ${fresh ? "border-amber bg-surface-2" : "border-transparent"}`}
    >
      <p className="text-[15px] leading-snug text-fg">{a.question}</p>
      <p className="mt-1.5 flex flex-wrap gap-x-2 text-[12px] text-fg-4">
        {a.storylineId && a.storylineTitle && (
          <Link href={`${base}/storylines/${a.storylineId}`} className="text-fg-3 hover:text-fg hover:underline">
            {a.storylineTitle}
          </Link>
        )}
        {a.sinceDay && a.toDay && (
          <span>
            · {dayLabel(a.sinceDay, false)} → {dayLabel(a.toDay)}
          </span>
        )}
        {a.createdAt && <span>· asked {timeLabel(a.createdAt)}</span>}
      </p>
      {OUTCOME[a.outcome] && <p className={`${mono} mt-3`}>{OUTCOME[a.outcome]}</p>}
      <p className="mt-3 text-[14px] leading-relaxed text-fg-2">
        <Cited text={a.text} sources={a.sources} />
        {a.outcome === "answered" && <CheckNote ok={a.numbersOk && a.linksOk} />}
      </p>
    </li>
  );
}

function Spinner() {
  return (
    <span
      role="status"
      aria-label="Writing the answer"
      className="h-3.5 w-3.5 animate-spin rounded-full border border-solid-fg/30 border-t-solid-fg"
    />
  );
}
