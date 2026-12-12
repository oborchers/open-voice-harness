import { gptConnectionOptions } from './adapter-settings';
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
export function voiceOutput(voice: string | undefined) {
  if (!voice) return {};
  return { output: { voice: voice.startsWith('voice_') ? { id: voice } : voice } };
}
export const wireAudio = {
  pcm24: { type: 'audio/pcm', rate: 24000 },
  pcm16: { type: 'audio/pcm', rate: 16000 },
  pcmu: { type: 'audio/pcmu', rate: 8000 },
  pcma: { type: 'audio/pcma', rate: 8000 },
} as const;

export function gptDelegation(input: LiveConnect) {
  const { backendModel, delegation, provider } = gptConnectionOptions(input.options);
  const { acknowledgement_delay_ms, decisions, functionStrict, responses } = provider ?? {};
  const settings = acknowledgement_delay_ms === undefined ? {} : { acknowledgement_delay_ms };
  if (delegation === 'client') return { ...settings, type: 'client' as const };
  if (delegation === 'decisions') return { ...settings, type: 'decisions' as const, decisions };
  const { hostedTools, ...options } = responses ?? {};
  const instructions = input.backendInstructions ?? input.instructions;
  const tools = [
    ...(input.tools ?? []).map(({ name, description, parameters }) => ({
      type: 'function',
      name,
      description,
      parameters,
      ...(functionStrict === undefined ? {} : { strict: functionStrict }),
    })),
    ...(input.hostedTools ?? []),
    ...(hostedTools ?? []),
  ];
  return {
    ...settings,
    type: 'responses' as const,
    responses: {
      model: backendModel,
      ...(instructions ? { instructions } : {}),
      ...options,
      ...(tools.length ? { tools } : {}),
    },
  };
}

export function startup(input: LiveConnect) {
  const { voice } = input;
  const { audioFormat, provider } = gptConnectionOptions(input.options);
  const { store, safety_identifier, triggers } = provider ?? {};
  return {
    type: gptProviderEvents.startSession,
    session: {
      model: input.model,
      instructions: input.instructions,
      ...(store === undefined ? {} : { store }),
      ...(safety_identifier === undefined ? {} : { safety_identifier }),
      ...(triggers === undefined
        ? {}
        : {
            triggers: triggers.map(({ direction, ...trigger }) => ({
              ...trigger,
              event_type:
                direction === 'input'
                  ? gptProviderEvents.inputTranscriptDelta
                  : gptProviderEvents.outputTranscriptDelta,
            })),
          }),
      ...(audioFormat || voice
        ? {
            audio: {
              ...(audioFormat ? { format: wireAudio[audioFormat] } : {}),
              ...voiceOutput(voice),
            },
          }
        : {}),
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
      delegation: gptDelegation(input),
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
