import type { SlotResolver, SummaryTransport } from '@ovh/core/contracts';
import { scheduler } from './provider';

export function summaryTransport(
  secret: SlotResolver,
  endpoint: string,
  idleMs = 0,
  dispatched?: () => (response: unknown) => void,
): SummaryTransport {
  return {
    async send(body, signal) {
      const key = await summaryKey(secret, signal);
      const idle = new AbortController();
      let cancel: (() => void) | undefined;
      const progress = () => {
        cancel?.();
        if (idleMs)
          cancel = scheduler.after(idleMs, () => idle.abort(new Error('Summary transport idle')));
      };
      progress();
      try {
        const observe = dispatched?.();
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body,
          signal: AbortSignal.any([signal, idle.signal]),
          timeout: false,
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw responseError(response);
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
        const result: unknown = await new Response(stream).json();
        observe?.(result);
        return result;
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
    throw Object.assign(notSent('Configured summary API key reference is missing'), {
      retryable: false,
    });
  }
  if (signal.aborted) throw notSent('Summary request aborted before sending');
  return key;
}

function notSent(message: string): Error & { chargeable: false } {
  return Object.assign(new Error(message), { chargeable: false as const });
}

function responseError(response: Response) {
  const retryable = [408, 409, 429].includes(response.status) || response.status >= 500;
  const header = response.headers.get('retry-after');
  const delay = header === null ? NaN : Number(header) * 1000;
  const retryAfterMs = Number.isFinite(delay) ? delay : Date.parse(header ?? '') - Date.now();
  return Object.assign(notSent('Summary request failed'), {
    retryable,
    ...(Number.isFinite(retryAfterMs) ? { retryAfterMs: Math.max(0, retryAfterMs) } : {}),
  });
}
