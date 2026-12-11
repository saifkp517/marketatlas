import Link from "next/link";
import { Live } from "@/components/live";
import { getLiveStats } from "@/lib/queries";

export const dynamic = "force-dynamic";

// First paint is server-rendered; components/live.tsx then keeps it updated over /api/stream.
export default async function Page() {
  const initial = await getLiveStats();
  return (
    <main className="mx-auto max-w-[1120px] px-4 py-8 sm:px-8 md:py-10">
      <header className="mb-8 border-b border-line pb-6">
        <h1 className="text-[28px] leading-[1.15] tracking-[-0.025em] text-fg">Admin</h1>
        <p className="mt-2 text-[14px] text-fg-3">
          Ingestion, storage and bandwidth. Read-only. ·{" "}
          <Link href="/chat-log" className="text-fg-2 underline decoration-line-strong underline-offset-2 hover:text-fg">
            Chat log
          </Link>{" "}
          ·{" "}
          <Link href="/classifier-log" className="text-fg-2 underline decoration-line-strong underline-offset-2 hover:text-fg">
            Classifier log
          </Link>
        </p>
      </header>
      <Live initial={initial} />
    </main>
  );
}
