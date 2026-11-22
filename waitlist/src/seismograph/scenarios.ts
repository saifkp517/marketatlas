// Illustrative alert scenarios (not real events). The figure rotates through these: random start, each tap advances.

export type Cluster = [headline: string, outlets: number, tag: "growing fast" | "steady" | "new"];

export interface Scenario {
  place: string;
  topic: string;
  time: string;
  current: number; // articles in the spike window
  baseline: number; // usual articles for this place and topic
  clusters: Cluster[];
}

export const SCENARIOS: Scenario[] = [
  { place: "Strait of Hormuz", topic: "Energy", time: "09:15", current: 38, baseline: 9,
    clusters: [["Tanker detained near Hormuz", 22, "growing fast"], ["Brent climbs on shipping fears", 11, "steady"], ["US Navy issues statement", 5, "new"]] },
  { place: "Red Sea", topic: "Shipping", time: "06:40", current: 54, baseline: 14,
    clusters: [["Carriers reroute around Cape of Good Hope", 27, "growing fast"], ["War-risk insurance premiums rise", 12, "steady"], ["Suez Canal transits fall", 8, "steady"]] },
  { place: "Taiwan Strait", topic: "Semiconductors", time: "11:20", current: 41, baseline: 12,
    clusters: [["Military drills announced near strait", 24, "growing fast"], ["Chipmaker shares slide in Asia trading", 10, "steady"], ["Shipping firms review routes", 6, "new"]] },
  { place: "Panama Canal", topic: "Climate", time: "14:05", current: 29, baseline: 6,
    clusters: [["Drought forces new draft limits", 15, "growing fast"], ["Vessel queue lengthens at canal", 9, "steady"], ["LNG shippers weigh alternatives", 4, "new"]] },
  { place: "Black Sea", topic: "Agriculture", time: "07:55", current: 33, baseline: 8,
    clusters: [["Grain corridor shipments disrupted", 18, "growing fast"], ["Wheat futures jump", 9, "steady"], ["Port insurers raise rates", 5, "new"]] },
  { place: "Strait of Malacca", topic: "Shipping", time: "16:30", current: 26, baseline: 7,
    clusters: [["Piracy incident reported near Singapore", 13, "growing fast"], ["Regional navies step up patrols", 7, "steady"], ["Freight rates tick higher", 4, "new"]] },
];

export const scenarioAt = (index: number) => SCENARIOS[((index % SCENARIOS.length) + SCENARIOS.length) % SCENARIOS.length];
export const labelOf = (s: Scenario) => `${s.place} · ${s.topic}`.toUpperCase();
