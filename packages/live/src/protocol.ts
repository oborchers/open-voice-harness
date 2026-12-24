import { gptConnectionOptions } from './adapter-settings';
import { responsesProviderSettings } from './responses-selection';
import { gptProviderEvents } from './provider-events';
import type { ExternalEnvelope, LiveConnect, LiveEvent, ProfileText } from '@ovh/core/contracts';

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
export function gptTranscript(
  type: string,
  event: Record<string, unknown>,
  providerGen: number,
): Extract<LiveEvent, { type: 'transcript' }> {
  const user = type === gptProviderEvents.inputTranscriptDelta;
  const { delta, event_id, response_id } = event;
  const startMs = number(event['start_ms']);
  const endMs = number(event['end_ms']);
  return {
    type: 'transcript',
    providerGen,
    role: user ? 'user' : 'assistant',
    text: text(delta),
    ...(typeof event_id === 'string' ? { providerEventId: event_id } : {}),
    ...(startMs !== undefined &&
    endMs !== undefined &&
    Number.isInteger(startMs) &&
    Number.isInteger(endMs) &&
    endMs >= startMs
      ? { providerTiming: { startMs, endMs } }
      : {}),
    ...(typeof response_id === 'string' ? { responseId: response_id } : {}),
  };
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

/**
 * GPT-Live speaks the moment it delegates and delegates again while it lacks an outcome. Both
 * models follow the same rules, so silence needs a result that says the request is settled.
 */
const settled = 'Done, nothing to say.';
const backendNote = `Your final text goes to the voice model, not to the caller, and must never be empty. Answers, failures, questions and open parts always come in words. Only when a success needs no words and nothing else is left to tell, the whole text is exactly: ${settled}`;
export const voiceNote = `When a delegation returns only "${settled}", the request is settled. Say nothing about it and do not delegate it again unless the caller asks.`;

/**
 * After a carried out call control GPT-Live keeps delegating the same request, because it cannot
 * tell that the sound or the microphone is off. The adapter tells it.
 */
const callControlNote =
  'The request to control the call is carried out and in effect. It is settled: do not confirm it, do not try again and do not delegate it again. Wait silently for the caller.';
export function settledNote({ source, text }: ExternalEnvelope): string | undefined {
  if (source !== 'tool:call_control') return;
  const { status, result } = object(JSON.parse(text));
  if (status === 'succeeded' && object(result)['accepted'] === true) return callControlNote;
}

function withNote(instructions: string | undefined, note: string): string {
  return instructions ? `${instructions}\n${note}` : note;
}

export function gptDelegation(input: LiveConnect) {
  const connection = gptConnectionOptions(input.options);
  const { backendModel, delegation, provider } = connection;
  const { acknowledgement_delay_ms, functionStrict } = provider ?? {};
  const settings = acknowledgement_delay_ms === undefined ? {} : { acknowledgement_delay_ms };
  if (delegation === 'client') return { ...settings, type: 'client' as const };
  const { hostedTools, options } = responsesProviderSettings(connection);
  const instructions = withNote(input.backendInstructions ?? input.instructions, backendNote);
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
      instructions,
      ...options,
      ...(tools.length ? { tools } : {}),
    },
  };
}

export function startup(input: LiveConnect) {
  const { voice } = input;
  const { audioFormat, delegation, provider, speechEagerness } = gptConnectionOptions(
    input.options,
  );
  const { store, safety_identifier } = provider ?? {};
  return {
    type: gptProviderEvents.startSession,
    session: {
      model: input.model,
      instructions:
        delegation === 'client' ? input.instructions : withNote(input.instructions, voiceNote),
      ...(input.model === 'gpt-live-1.2' && speechEagerness !== undefined
        ? { speech_eagerness: speechEagerness }
        : {}),
      ...(store === undefined ? {} : { store }),
      ...(safety_identifier === undefined ? {} : { safety_identifier }),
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
