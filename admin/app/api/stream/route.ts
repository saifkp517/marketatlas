import { getLiveStats } from "@/lib/queries";
import { sse } from "@/lib/sse";

export const dynamic = "force-dynamic";

// The overview's live numbers, every 5 s.
export async function GET(req: Request) {
  return sse(req, getLiveStats, 5000);
}
