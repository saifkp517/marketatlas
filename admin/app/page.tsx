import { Live } from "@/components/live";
import { getLiveStats } from "@/lib/queries";

export const dynamic = "force-dynamic";

// First paint is server-rendered; components/live.tsx then keeps it updated over /api/stream.
export default async function Page() {
  return <Live initial={await getLiveStats()} />;
}
