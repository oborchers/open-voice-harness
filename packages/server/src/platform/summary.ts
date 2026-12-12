import type { SlotResolver, SummaryTransport } from '@ovh/core/contracts';
import { scheduler } from './provider';

// Give the connection time to make progress while releasing a stalled request.
const summaryNetworkIdleMs = 30_000;

export function summaryTransport(
  secret: SlotResolver,
  endpoint: string,
  idleMs = summaryNetworkIdleMs,
): SummaryTransport {
  return {
    async send(body, signal) {
      const key = await summaryKey(secret, signal);
      const idle = new AbortController();
      let cancel: (() => void) | undefined;
      const progress = () => {
        cancel?.();
        cancel = scheduler.after(idleMs, () => idle.abort(new Error('Summary transport idle')));
      };
      progress();
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body,
          signal: AbortSignal.any([signal, idle.signal]),
          timeout: false,
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw notSent('Summary request failed');
        }
        progress();
        const stream = response.body?.pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
              progress();
              controller.enqueue(chunk);
            },
          }),
        );
        return (await new Response(stream).json()) as unknown;
      } finally {
        cancel?.();
      }
    },
  };
}

async function summaryKey(secret: SlotResolver, signal: AbortSignal): Promise<string> {
  if (signal.aborted) throw notSent('Summary request aborted before sending');
  let key: string;
  try {
    key = await secret('api_key')();
  } catch {
    throw notSent('Configured summary API key reference is missing');
  }
  if (signal.aborted) throw notSent('Summary request aborted before sending');
  return key;
}

function notSent(message: string): Error & { chargeable: false } {
  return Object.assign(new Error(message), { chargeable: false as const });
}
