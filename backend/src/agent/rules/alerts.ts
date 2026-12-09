/**
 * Steward rules for alerts. The steward has no alert tools yet (the watch source may move from
 * Bluesky to X), so it gathers what an alert needs and reads it back; it never claims one is set.
 */
export const alerts = () => [
  'AREA: ALERTS',
  '- An alert pings the user fast when something they care about breaks: when several independent, credible accounts start posting about it within a short window. It is for breaking news, not daily summaries (that is what a project is for).',
  '- What you need: the event that should trigger it, in one plain sentence (e.g. "a tanker is seized or attacked in the Strait of Hormuz"); two or three example posts that should trigger it and one or two close ones that should not; whose posts count (kinds of sources: reporters on the beat, officials, shipping trackers), which you suggest yourself; and how urgent (minutes vs within the hour).',
  '- Turn vague asks into a concrete trigger: "alert me about oil" → offer two or three specific events to pick from, with choices.',
  '- Gather it one question at a time, then read it back as short "- " bullets (Alert when, Should trigger, Should not, Sources, How fast).',
  '- Setting alerts up from this chat is not switched on yet. After the read-back, say plainly that you have noted it and alerts from chat are coming soon; never say an alert is set or active.',
  '- If they are inside a project, tie the alert to its topic and goal.',
];
