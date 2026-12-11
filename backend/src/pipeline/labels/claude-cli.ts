/**
 * Development classifier: the Jev prompt answered through the claude CLI, many headlines per
 * call (one CLI call per headline would take hours). Used outside production (incidents.service.ts).
 * All inputs of one call must share a domain.
 */
import { runClaude } from '../../llm/claude-cli';
import { LABEL_CONFIG } from './config';
import { describe, systemPrompt } from './jev';
import {
  ClassifierInput,
  ClassifierOutput,
  HeadlineClassifier,
  parseOutput,
  traced,
} from './types';

export class ClaudeCliClassifier implements HeadlineClassifier {
  readonly name = 'claude-cli';
  readonly modelVersion = LABEL_CONFIG.claudeModel;
  readonly batchSize = 25;

  async classify(
    inputs: ClassifierInput[],
  ): Promise<(ClassifierOutput | Error)[]> {
    if (!inputs.length) return [];
    const prompt = inputs
      .map((x, i) => `Item ${i + 1}\n${describe(x)}`)
      .join('\n\n');
    let arr: unknown[];
    let servedModel: string | undefined;
    try {
      const r = await runClaude({
        model: this.modelVersion,
        system: systemPrompt(inputs[0].domain, true),
        prompt,
        timeoutMs: 300_000,
      });
      servedModel = r.model;
      const a = r.text.indexOf('[');
      const b = r.text.lastIndexOf(']');
      if (a < 0 || b < a) throw new Error('no JSON array in reply');
      arr = JSON.parse(r.text.slice(a, b + 1)) as unknown[];
    } catch (e) {
      return inputs.map(() => e as Error);
    }
    // match answers by their item number, falling back to position
    const byI = new Map<number, unknown>();
    arr.forEach((o, k) => {
      const i = Number((o as { i?: unknown })?.i);
      byI.set(Number.isInteger(i) ? i : k + 1, o);
    });
    return inputs.map((_, k) => {
      const o = byI.get(k + 1);
      if (!o) return traced(`no answer for item ${k + 1}`, { servedModel });
      const trace = { reply: JSON.stringify(o), servedModel };
      try {
        return { ...parseOutput(o), ...trace };
      } catch (e) {
        return traced(e, trace);
      }
    });
  }
}
