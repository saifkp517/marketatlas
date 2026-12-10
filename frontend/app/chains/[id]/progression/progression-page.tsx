"use client";

import { ChainFrame } from "@/components/chain/frame";
import { StoryProgression } from "@/components/story-progression";

// The chain's events as one forward-reading timeline (components/story-progression.tsx).
export function ProgressionPage() {
  return <ChainFrame>{({ chain }) => <StoryProgression chainId={chain.id} />}</ChainFrame>;
}
