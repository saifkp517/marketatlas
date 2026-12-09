/**
 * The steward's rulebooks, one per area, chosen per turn instead of one long prompt:
 *   - insights: the chat is on a project (its news, research, the goal)
 *   - creation: no project, or the user talks about setting up / watching something new
 *   - alerts:   the user talks about being alerted, pinged, notified
 * pickAreas is the cheap router (page context + keywords over the message and the last few user
 * messages); loadRules is the steward's way out when the router guessed wrong.
 */
import { alerts } from './alerts';
import { core } from './core';
import { creation } from './creation';
import { insights } from './insights';

export type Area = 'creation' | 'insights' | 'alerts';
export const AREAS: Area[] = ['creation', 'insights', 'alerts'];

const ALERT_WORDS = /\b(alerts?|alerted|notify|notif\w*|ping|pinged|heads[- ]?up|let me know (when|if)|tell me (when|if)|warn me)\b/i;
const CREATE_WORDS = /\b(new project|set ?up|create|start (a|tracking|watching|monitoring)|keep an eye|watch|track|monitor(ing)?)\b/i;

/** How many earlier user messages the router also reads, so an area sticks for a few turns. */
const LOOKBACK = 3;

export function pickAreas(message: string, history: { role: string; text: string }[], projectId: string | null): Area[] {
  const recent = [message, ...history.filter((m) => m.role === 'user').slice(-LOOKBACK).map((m) => m.text)].join('\n');
  const out = new Set<Area>();
  if (projectId) out.add('insights');
  if (!projectId || CREATE_WORDS.test(message)) out.add('creation');
  if (ALERT_WORDS.test(recent)) out.add('alerts');
  return AREAS.filter((a) => out.has(a));
}

export function rulesFor(area: Area, datasetInfo: string): string {
  return (area === 'insights' ? insights(datasetInfo) : area === 'alerts' ? alerts() : creation()).join('\n');
}

export const stewardPrompt = (areas: Area[]) => (datasetInfo: string) =>
  [...core(), '', ...areas.map((a) => rulesFor(a, datasetInfo) + '\n')].join('\n');
