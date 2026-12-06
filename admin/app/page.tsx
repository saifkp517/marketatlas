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
        <p className="mt-2 text-[14px] text-fg-3">Ingestion, storage and bandwidth. Read-only.</p>
      </header>
      <Live initial={initial} />
    </main>
  );
}
