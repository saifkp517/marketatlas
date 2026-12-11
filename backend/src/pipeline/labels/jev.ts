/**
 * TypeSafe Jev through OpenRouter, pinned to LABEL_CONFIG.jevModel. One call per headline.
 * Needs OPENROUTER_API_KEY. A reply served by any other model is refused, so a provider
 * re-route can never write labels under the pinned version.
 */
import { LABEL_CONFIG } from './config';
import {
  ClassifierInput,
  ClassifierOutput,
  DomainDef,
  HeadlineClassifier,
  parseOutput,
  REASONS,
  traced,
} from './types';

const URL = 'https://openrouter.ai/api/v1/chat/completions';

export function systemPrompt(d: DomainDef, batch = false): string {
  return [
    `You label news headlines for a ${d.domain} monitoring product.`,
    `Incident: ${d.incidentDef}`,
    `Commentary: ${d.commentaryDef}`,
    'Judge what the headline reports, not its tone. A headline that reports a new event that',
    'happened is an incident; a headline whose news is a reaction, opinion, price move,',
    'preview or background on an event is commentary.',
    `reason must be one of: ${REASONS.join(', ')}.`,
    batch
      ? 'Answer with a JSON array only, one object per item in the same order: [{"i": <item number>, "label": "incident" | "commentary", "reason": "...", "confidence": 0..1}, ...]'
      : 'Answer with JSON only: {"label": "incident" | "commentary", "reason": "...", "confidence": 0..1}',
  ].join('\n');
}

export function describe(input: ClassifierInput): string {
  const ev = input.events
    .map(
      (e) =>
        `${e.actor1 ?? '-'} > ${e.actor2 ?? '-'} cameo ${e.rootCode ?? '?'} at ${e.place ?? '?'}`,
    )
    .join('; ');
  return [
    `Headline: ${input.headline}`,
    input.places.length ? `Places: ${input.places.join(', ')}` : '',
    input.orgs.length ? `Organisations: ${input.orgs.join(', ')}` : '',
    ev ? `GDELT events: ${ev}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export class JevClassifier implements HeadlineClassifier {
  readonly name = 'jev-openrouter';
  readonly modelVersion = LABEL_CONFIG.jevModel;
  readonly batchSize = 1;

  constructor(
    private readonly apiKey = process.env.OPENROUTER_API_KEY,
    private readonly http: typeof fetch = fetch,
  ) {}

  async classify(inputs: ClassifierInput[]) {
    const out: (ClassifierOutput | Error)[] = [];
    for (const i of inputs) out.push(await this.one(i).catch((e: Error) => e));
    return out;
  }

  private async one(input: ClassifierInput): Promise<ClassifierOutput> {
    if (!this.apiKey) throw new Error('OPENROUTER_API_KEY is not set');
    const res = await this.http(URL, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: this.modelVersion,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt(input.domain) },
          { role: 'user', content: describe(input) },
        ],
      }),
      signal: AbortSignal.timeout(LABEL_CONFIG.timeoutMs),
    });
    if (!res.ok)
      throw new Error(
        `OpenRouter ${res.status}: ${(await res.text()).slice(0, 200)}`,
      );
    const body = (await res.json()) as {
      model?: string;
      choices?: { message?: { content?: string } }[];
    };
    const content = body.choices?.[0]?.message?.content;
    const trace = { reply: content, servedModel: body.model };
    // OpenRouter may append a dated suffix to the slug; anything else is a different model
    if (body.model && !body.model.startsWith(this.modelVersion))
      throw traced(
        `served by ${body.model}, pinned ${this.modelVersion}`,
        trace,
      );
    if (!content) throw traced('empty reply', trace);
    try {
      return { ...parseOutput(content), ...trace };
    } catch (e) {
      throw traced(e, trace);
    }
  }
}
