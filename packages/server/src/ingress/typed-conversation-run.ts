import { previewsAgentFolder } from '@ovh/core/contracts';
import type { profileText } from '@ovh/core';
import type { JsonValue, LiveTool, ModelProvider } from '@ovh/core/contracts';

/** How a queued message is answered, fixed when it is accepted. */
export type TextRoute = { kind: 'text'; model: ModelProvider; zone: string };
export type LiveRoute = {
  kind: 'live';
  zone: string;
  callId: string;
  reply: ReturnType<typeof profileText>;
  acknowledged: boolean;
};
export type AcceptedRoute = TextRoute | LiveRoute;

export function allowedInBatch(
  tools: readonly LiveTool[],
  calls: readonly { name: string }[],
  allowed: ((name: string, input: JsonValue) => boolean) | undefined,
) {
  const preview = previewsAgentFolder(calls);
  const names = new Set(tools.map(({ name }) => name));
  return ({ name, input }: { name: string; input: JsonValue }) =>
    names.has(name) && (!preview || name !== 'agent_submit') && (!allowed || allowed(name, input))
      ? [name]
      : [];
}

export function appendAnswer(answer: string, step: string): string {
  return answer && step ? answer + '\n\n' + step : answer || step;
}

export /** Release the queue when an adapter ignores cancellation. The turn still checks the signal before effects. */
async function cancellable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let cancel!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(new Error('Text message cancelled'));
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}
