import { gptProviderEvents } from './provider-events';
import type { ExternalEnvelope, LiveConnect, ProfileText } from '@ovh/core/contracts';

export function object(value: unknown): { [key: string]: unknown } {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as { [key: string]: unknown })
    : {};
}
export function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
export function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}
export function startup(input: LiveConnect): object {
  return {
    type: gptProviderEvents.startSession,
    session: {
      model: input.model,
      instructions: input.instructions,
      audio: { format: { type: 'audio/pcm', rate: 24000 }, output: { voice: input.voice } },
      input: [
        ...[input.stateBrief, input.summaryBrief, input.historyBrief].flatMap((brief) =>
          brief
            ? [
                {
                  type: 'message',
                  role: 'developer',
                  content: [{ type: 'input_text', text: quoted(brief) }],
                },
              ]
            : [],
        ),
        ...input.history.map((item) => ({
          type: 'message',
          role: item.role,
          content: [
            { type: item.role === 'assistant' ? 'output_text' : 'input_text', text: item.text },
          ],
        })),
        ...(input.history.length && input.historyBoundary
          ? [
              {
                type: 'message',
                role: 'developer',
                content: [{ type: 'input_text', text: input.historyBoundary }],
              },
            ]
          : []),
      ],
      delegation:
        input.delegation === 'client'
          ? { type: 'client' }
          : {
              type: 'responses',
              responses: {
                model: input.backendModel,
                instructions: input.backendInstructions ?? input.instructions,
                parallel_tool_calls: false,
                tools: [
                  ...(input.tools ?? []).map((tool) => ({
                    ...tool,
                    type: 'function',
                    strict: true,
                  })),
                  ...(input.hostedTools ?? []),
                ],
              },
            },
    },
  };
}
export function quoted(input: ExternalEnvelope | ProfileText): string {
  // ExternalEnvelope has already been logged by the core boundary.
  return typeof input === 'string' ? input : JSON.stringify({ external: input });
}
export function base64(samples: Int16Array): string {
  let binary = '';
  for (const sample of samples) {
    binary += String.fromCharCode(sample & 255, (sample >> 8) & 255);
  }
  return btoa(binary);
}
