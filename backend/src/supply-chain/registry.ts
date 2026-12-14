/**
 * The supply-chain graphs the app knows about. A supply chain is an org-less project whose
 * config has a metadata filter; `metadata.graph` names its graph here (default 'lng').
 * The UI reads layers from here, so a chain with other node kinds needs no frontend change.
 */
import { CORRIDORS, FEEDGAS, NODES, NODE_OPERATORS } from './lng-graph';
import type { Corridor, FeedgasLink, LngNode } from './lng-graph';

export interface ChainLayer {
  kind: string;
  label: string;
}

export interface ChainGraph {
  key: string;
  /** When the hand-maintained graph was last edited. */
  updated: string;
  layers: ChainLayer[];
  nodes: Record<string, LngNode>;
  /** Companies that run a node (the UI's terminal panel). */
  operators: Partial<Record<string, string[]>>;
  feedgas: FeedgasLink[];
  corridors: Corridor[];
}

const LNG: ChainGraph = {
  key: 'lng',
  updated: '2026-12-10',
  layers: [
    { kind: 'gas_field', label: 'Fields' },
    { kind: 'liquefaction', label: 'Plants' },
    { kind: 'chokepoint', label: 'Chokepoints' },
    { kind: 'regas', label: 'Terminals' },
  ],
  nodes: NODES,
  operators: NODE_OPERATORS,
  feedgas: FEEDGAS,
  corridors: CORRIDORS,
};

export const GRAPHS: Record<string, ChainGraph> = { lng: LNG };
