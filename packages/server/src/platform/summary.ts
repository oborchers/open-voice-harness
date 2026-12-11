import type { SummaryTransport } from '@ovh/core/contracts';
import { liveSessionEndpoint } from './provider';
import { environment } from './runtime';

/** Existing environment credential ownership stays in the runtime boundary. */
export function summaryTransport(
  apiKeyEnv: string,
  endpoint = liveSessionEndpoint.replace(/^ws/, 'http').replace('/live/sessions', '/responses'),
): SummaryTransport {
  return {
    async send(body, signal) {
      if (signal.aborted) throw notSent('Summary request aborted before sending');
      const key = environment(apiKeyEnv);
      if (!key) throw notSent('Configured summary API key environment variable is missing');
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body,
        signal,
      });
      if (!response.ok) throw notSent('Summary request failed');
      return (await response.json()) as unknown;
    },
  };
}

function notSent(message: string): Error & { chargeable: false } {
  return Object.assign(new Error(message), { chargeable: false as const });
}
