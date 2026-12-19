import { ClustersLive } from "@/components/clusters-live";
import { getClusterSummary, getClusters, parseFilters } from "@/lib/clusters";

export const dynamic = "force-dynamic";

export default async function ClustersPage({ searchParams }: { searchParams: Promise<{ [k: string]: string | string[] | undefined }> }) {
  const f = parseFilters(await searchParams);
  const [summary, list] = await Promise.all([getClusterSummary(), getClusters(f)]);
  return <ClustersLive filters={f} initial={{ at: new Date().toISOString(), summary, list }} />;
}
