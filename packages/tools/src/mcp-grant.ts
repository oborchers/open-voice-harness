import { OAuthTokensSchema } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { JsonValue } from '@ovh/core/contracts';

type Grant = { [key: string]: JsonValue };

function fields(value: JsonValue | undefined): Grant {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

/** Whether the store holds a successor of the refresh token that was used. */
export function holdsSuccessor(stored: JsonValue | undefined, used: string | undefined): boolean {
  const parsed = OAuthTokensSchema.safeParse(fields(stored)['tokens']);
  const newer = parsed.success ? parsed.data.refresh_token : undefined;
  return used !== undefined && newer !== undefined && newer !== used;
}

/** Replaces every secret of a sign-in, and the accesses sent lately, in a text. */
export function redactGrant(grant: Grant, sent: readonly string[], text: string): string {
  const tokens = fields(grant['tokens']);
  const secrets = [
    tokens['access_token'],
    tokens['refresh_token'],
    grant['verifier'],
    fields(grant['client'])['client_secret'],
    ...sent,
  ];
  for (const secret of secrets)
    if (typeof secret === 'string' && secret) text = text.split(secret).join('[credential]');
  return text;
}
