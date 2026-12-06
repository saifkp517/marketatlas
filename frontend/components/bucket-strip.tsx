"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/auth-client";
import { projectsPath } from "@/lib/projects";
import { mono } from "@/lib/ui";

type Bucket = { id: string; name: string; description: string | null; keywords: string[]; examples: number; articles: number; articles24h: number };

// Topics of a semantic project with their article counts. Theme projects have none: renders nothing.
export function BucketStrip({ orgId, projectId }: { orgId: string; projectId: string }) {
  const [buckets, setBuckets] = useState<Bucket[] | null>(null);
  useEffect(() => {
    queueMicrotask(async () => {
      const { data } = await api<Bucket[]>(`${projectsPath(orgId)}/${projectId}/buckets`);
      setBuckets(data ?? []);
    });
  }, [orgId, projectId]);
  if (!buckets?.length) return null;
  return (
    <section aria-label="Topics">
      <p className={`${mono} mb-2`}>Topics · articles last 24h / total</p>
      <div className="flex flex-wrap gap-2">
        {buckets.map((b) => (
          <div key={b.id} title={b.description ?? undefined} className="min-w-[160px] flex-1 rounded-lg border border-line bg-surface-2 px-3 py-2.5">
            <p className="truncate text-[13px] text-fg">{b.name}</p>
            <p className="mt-0.5 text-[12px] text-fg-3 tabular-nums">
              <span className="text-fg-2">{b.articles24h.toLocaleString("en")}</span> / {b.articles.toLocaleString("en")}
            </p>
          </div>
        ))}
      </div>
    </section>
  );
}
