import { getClusterSummary, getClusters, parseFilters } from "@/lib/clusters";
import { sse } from "@/lib/sse";

export const dynamic = "force-dynamic";

// The clusters page's summary and current list page, every 10 s, for the filters in the query string.
export async function GET(req: Request) {
  const f = parseFilters(Object.fromEntries(new URL(req.url).searchParams));
  return sse(req, async () => ({ at: new Date().toISOString(), summary: await getClusterSummary(), list: await getClusters(f) }), 10000);
}
