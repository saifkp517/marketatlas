"use client";

import { useState } from "react";
import { ChatInput, ChatLog, Markdown, Suggestions, type ChatMessage } from "@/components/chat";
import { SectionLabel } from "@/components/intel";
import { api } from "@/lib/auth-client";
import { mono } from "@/lib/ui";
import { ProjectFrame, type ProjectContext } from "../project-frame";

export function ResearchPage() {
  return <ProjectFrame>{(ctx) => <Research {...ctx} />}</ProjectFrame>;
}

type Source = { n: number; url: string; title: string; outlet: string | null; date: string };
type Answer = { answer: string; gaps: string; sources: Source[]; answered: boolean };
type Turn = ChatMessage & { sources?: Source[]; gaps?: string };

const STARTERS = [
  "What were the most important developments this week?",
  "Which incidents involved tankers, and what happened to them?",
  "How did coverage change day by day?",
];

// Ask the researcher about this project's saved news. Answers cite numbered headlines;
// follow-ups carry the last few turns.
function Research({ orgId, project }: ProjectContext) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  async function ask(q: string) {
    const question = q.trim();
    if (!question) return;
    const history: { question: string; answer: string }[] = [];
    for (let i = 0; i + 1 < turns.length; i += 2)
      if (turns[i].role === "user" && turns[i + 1]?.role === "agent")
        history.push({ question: turns[i].text, answer: turns[i + 1].text });
    setTurns((t) => [...t, { role: "user", text: question }]);
    setText("");
    setBusy(true);
    const { data, error } = await api<Answer>(`/api/workspaces/${orgId}/projects/${project.id}/research`, {
      method: "POST",
      body: { question, history },
    });
    setBusy(false);
    setTurns((t) => [
      ...t,
      data
        ? { role: "agent", text: data.answer || "I couldn't reach an answer in time. Try a narrower question.", sources: data.sources, gaps: data.gaps }
        : { role: "agent", text: error?.message ?? "That didn't work." },
    ]);
  }

  return (
    <section className="mx-auto flex min-h-[60vh] max-w-[760px] flex-col">
      <SectionLabel>Research · ask about this project&apos;s news</SectionLabel>
      {!turns.length && (
        <div className="mb-6 space-y-4">
          <p className="text-[14px] text-fg-3">
            Ask a question in plain words. Answers are built from the headlines saved in this project, with numbered sources.
          </p>
          <Suggestions items={STARTERS} onPick={ask} />
        </div>
      )}
      <div className="flex-1">
        <ChatLog
          messages={turns}
          busy={busy}
          busyText="Researching the saved news…"
          render={(m) => {
            const t = m as Turn;
            const byN = new Map((t.sources ?? []).map((s) => [s.n, s.url]));
            return (
              <>
                <Markdown text={t.text} cite={(n) => byN.get(n)} />
                {t.gaps && <p className="mt-3 text-[13px] text-fg-4">Not shown by the data: {t.gaps}</p>}
                {!!t.sources?.length && (
                  <details className="mt-3">
                    <summary className={`${mono} cursor-pointer`}>{t.sources.length} sources</summary>
                    <ol className="mt-2 space-y-1 text-[13px]">
                      {t.sources.map((s) => (
                        <li key={s.n} className="flex gap-2">
                          <span className="w-7 shrink-0 text-fg-4">[{s.n}]</span>
                          <a href={s.url} target="_blank" rel="noreferrer" className="text-fg-2 hover:text-fg">
                            {s.title}
                            <span className="text-fg-4"> · {s.outlet ?? ""} {s.date}</span>
                          </a>
                        </li>
                      ))}
                    </ol>
                  </details>
                )}
              </>
            );
          }}
        />
      </div>
      <ChatInput value={text} onChange={setText} onSend={() => ask(text)} busy={busy} placeholder="Ask about this project's news" />
    </section>
  );
}
