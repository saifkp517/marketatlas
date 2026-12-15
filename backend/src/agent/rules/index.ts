/**
 * The steward's prompt is core.ts alone: it searches the headline corpus and nothing else.
 * insights is the rulebook for reading one project; only the project tools' loadRules serves it.
 */
import { core } from './core';
import { insights } from './insights';

export type Area = 'insights';
export const AREAS: Area[] = ['insights'];

export function rulesFor(_area: Area, datasetInfo: string): string {
  return insights(datasetInfo).join('\n');
}

export const stewardPrompt = () => core().join('\n');
