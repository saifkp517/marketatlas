/**
 * The environment decides how LLM calls are made, by NODE_ENV alone:
 *   production   headline classification: Jev (OPENROUTER_API_KEY)
 *                everything else (agents, briefs, summaries, setup, watch): the Anthropic API
 *                (ANTHROPIC_API_KEY). The server needs no claude CLI.
 *   development  both through the local `claude -p` CLI; no API keys are used.
 */
export const isProduction = () => process.env.NODE_ENV === 'production';

/** Production starts only with both keys, so a missing one fails the deploy, not a request. */
export function assertLlmKeys() {
  if (!isProduction()) return;
  const missing = ['ANTHROPIC_API_KEY', 'OPENROUTER_API_KEY'].filter(
    (k) => !process.env[k],
  );
  if (missing.length)
    throw new Error(
      `NODE_ENV=production needs ${missing.join(' and ')} (see deploy/README.md)`,
    );
}
