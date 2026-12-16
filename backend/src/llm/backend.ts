/**
 * The environment decides how LLM calls are made, by NODE_ENV alone:
 *   production   the Anthropic API (ANTHROPIC_API_KEY). The server needs no claude CLI.
 *   development  the local `claude -p` CLI; no API key is used.
 */
export const isProduction = () => process.env.NODE_ENV === 'production';

/** Production starts only with the key, so a missing one fails the deploy, not a request. */
export function assertLlmKeys() {
  if (isProduction() && !process.env.ANTHROPIC_API_KEY)
    throw new Error(
      'NODE_ENV=production needs ANTHROPIC_API_KEY (see deploy/README.md)',
    );
}
