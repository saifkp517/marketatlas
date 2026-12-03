"use client";

import { useChart, type Unavailable } from "@/lib/analytics";
import { Panel, useAx } from "./kit";

/** News activity vs market moves. There is no market price data in this workspace, so it says so. */
export function MarketPanel() {
  const ax = useAx();
  const chart = useChart<Unavailable>(ax.orgId, ax.projectId, "market", ax.range, {});
  return (
    <Panel id="market" title="Market correlation · news activity vs market moves" basis={["estimate"]} chart={chart} height={120}>
      {() => null}
    </Panel>
  );
}
