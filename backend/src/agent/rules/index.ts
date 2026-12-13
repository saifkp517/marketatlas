/**
 * The steward's rulebooks, one per area, chosen per turn instead of one long prompt:
 *   - insights: the chat is on a project (its news, research, the goal)
 * Project creation is switched off until it is rebuilt on the corpus search, so outside a
 * project the steward runs on its core rules alone. pickAreas is the cheap router (page context);
 * loadRules is the steward's way out when the router guessed wrong.
 */
import { core } from './core';
import { insights } from './insights';

export type Area = 'insights';
export const AREAS: Area[] = ['insights'];

export function pickAreas(
  _message: string,
  _history: { role: string; text: string }[],
  projectId: string | null,
): Area[] {
  return projectId ? ['insights'] : [];
}

export function rulesFor(_area: Area, datasetInfo: string): string {
  return insights(datasetInfo).join('\n');
}

export const stewardPrompt = (areas: Area[]) => (datasetInfo: string) =>
  [...core(), '', ...areas.map((a) => rulesFor(a, datasetInfo) + '\n')].join(
    '\n',
  );
