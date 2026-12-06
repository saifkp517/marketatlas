"use client";

import { useEffect, useState } from "react";
import type { LiveStats } from "@/lib/queries";

const int = (n: number) => n.toLocaleString("en-US");
const bytes = (n: number) => {
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  for (; n >= 1024 && i < u.length - 1; i++) n /= 1024;
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
};
const label = "font-mono text-[10.5px] tracking-[0.08em] uppercase text-fg-4";

function Tile({ name, value, hint }: { name: string; value: string; hint: string }) {
  return (
    <div className="border border-line bg-surface p-5">
      <div className={label}>{name}</div>
      <div className="mt-3 text-[32px] leading-none tracking-[-0.02em] text-fg tabular-nums">{value}</div>
      <div className="mt-3 text-[12px] text-fg-3">{hint}</div>
    </div>
  );
}

// Subscribes to /api/stream and re-renders on every push; EventSource reconnects by itself.
export function Live({ initial }: { initial: LiveStats }) {
  const [s, setS] = useState(initial);
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const es = new EventSource("/api/stream");
    es.onmessage = (e) => {
      setS(JSON.parse(e.data));
      setOnline(true);
    };
    es.onerror = () => setOnline(false);
    return () => es.close();
  }, []);

  return (
    <>
      <div className="mb-4 flex items-center gap-2 text-[12px] text-fg-3">
        <span className={`h-1.5 w-1.5 rounded-full ${online ? "bg-[#0aac23]" : "bg-danger"}`} />
        {online ? "Live" : "Reconnecting"} · updated {s.at.slice(11, 19)} UTC
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Tile name="Files ingested" value={int(s.ingested.files)} hint={`GDELT files · ${int(s.ingested.runs)} project reads · ${int(s.ingested.lastHour)} in last hour`} />
        <Tile name="Files stored" value={int(s.stored.articles)} hint={`articles · database ${bytes(s.stored.dbBytes)}`} />
        <Tile
          name="Bandwidth"
          value={bytes(s.bandwidth.bytes)}
          hint={`${bytes(s.bandwidth.lastHour)} in last hour${s.bandwidth.untracked ? ` · ${int(s.bandwidth.untracked)} older files untracked` : ""}`}
        />
      </div>
      <table className="mt-6 w-full border border-line text-[13px]">
        <thead>
          <tr className="border-b border-line text-left">
            <th className={`${label} px-4 py-2 font-normal`}>Project</th>
            <th className={`${label} px-4 py-2 text-right font-normal`}>Articles stored</th>
          </tr>
        </thead>
        <tbody>
          {s.stored.projects.map((p) => (
            <tr key={p.name} className="border-b border-line last:border-0">
              <td className="px-4 py-2 text-fg-2">{p.name}</td>
              <td className="px-4 py-2 text-right text-fg tabular-nums">{int(p.articles)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
