import type { SlotResolver, SummaryTransport } from '@ovh/core/contracts';

export function summaryTransport(
  secret: SlotResolver,
  endpoint = 'https://api.openai.com/v1/responses',
): SummaryTransport {
  return {
    async send(body, signal) {
      if (signal.aborted) throw notSent('Summary request aborted before sending');
      let key: string;
      try {
        key = await secret('api_key')();
      } catch {
        throw notSent('Configured summary API key reference is missing');
      }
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
