import { gptConnectionOptions } from './adapter-settings';
import { responsesProviderSettings } from './responses-selection';
import { gptProviderEvents } from './provider-events';
import { defaultVoice } from './default-voices';
import { strictFunction } from './openai-strict';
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
function voiceOutput(voice: string | undefined) {
  if (!voice) return {};
  return { output: { voice: voice.startsWith('voice_') ? { id: voice } : voice } };
}
/**
 * GPT-Live speaks the moment it delegates and delegates again while it lacks an outcome. Both
 * models follow the same rules, so silence needs a result that says the request is settled.
 */
const settled = 'Done, nothing to say.';
/** What a model answers on its own. One rule for every path that needs it: spoken and typed words. */
const answeredDirectly = 'greetings, simple questions or arithmetic that you can answer yourself';
/** The backend gets typed words as this quote. Without the note it could take them for data. */
const typedNote = `A user message that quotes the source "user:typed" holds what the caller typed. Act on its text as on a spoken request. Call no tool for ${answeredDirectly}.`;
const backendNote = `Your final text goes to the voice model, not to the caller, and must never be empty. Answers, failures, questions and open parts always come in words. OVH confirms a successful handoff aloud, so leave that out. Only when a success needs no words and nothing else is left to tell, the whole text is exactly: ${settled}`;
/** For the voice model after typed words that went to the backend, so only one of them answers. */
export const typedHandoffNote =
  'The caller typed the newest message in your context. The backend already has it and works on it. Do not delegate it and do not answer it yourself. Say its answer when it arrives.';
/**
 * The voice model has no tools, but the instructions it shares with its backend read as if it did.
 * Without this it can announce an action and hand nothing over.
 */
const delegationPolicy = `Delegation policy:
You have no tools of your own. You cannot show, send, ask, look up, change or run anything yourself. Your backend has every tool, skill and agent named in these instructions, so wherever they say to use one, delegate to the backend.
Delegate to the backend at once when a request needs any of that, when the caller answers or decides something the backend asked, or when they correct work already running.
Announcing it starts nothing: delegate in the same turn in which you say that you do it. Say that something is done only after the backend has returned that result.
Do not delegate ${answeredDirectly}, repeating a result you already have, or a request that is already running. When you cannot tell what the caller wants, ask briefly first.`;
export const voiceNote = `${delegationPolicy}
When a delegation returns only "${settled}", the request is settled. Say nothing about it, unless you are told that it is passed on and confirmed, and do not delegate it again unless the caller asks.`;

/**
 * After a carried out call control GPT-Live keeps delegating the same request, because it cannot
 * tell that the sound or the microphone is off. The adapter tells it.
 */
const callControlNote =
  'The request to control the call is carried out and in effect. It is settled: do not confirm it, do not try again and do not delegate it again. Wait silently for the caller.';
/** A request that was passed on is delegated and announced again in the same way. */
export const handoffNote =
  'What was sent so far is passed on and confirmed. Unless you have already confirmed it, say once, in a few words, that it is out. Do not announce it again, try it again or delegate it again unless the caller asks. It does not cover anything the caller added since: delegate each such addition that you have not delegated yet, and never call it passed on before it is. This confirms only that it was passed on, not what its receiver does or answers, so claim no outcome of it. Report answers and other results you were given as usual.';
export function settledNote({ source, text }: ExternalEnvelope): string | undefined {
  if (source === 'tool:call_control' && text.includes('"accepted":true')) return callControlNote;
}

function withNote(instructions: string | undefined, note: string): string {
  return instructions ? `${instructions}\n${note}` : note;
}

export function gptDelegation(input: LiveConnect) {
  const connection = gptConnectionOptions(input.options);
  const { backendModel, provider } = connection;
  const { acknowledgement_delay_ms, functionStrict } = provider ?? {};
  const settings = acknowledgement_delay_ms === undefined ? {} : { acknowledgement_delay_ms };
  const { hostedTools, options } = responsesProviderSettings(connection);
  const instructions = withNote(
    input.backendInstructions ?? input.instructions,
    `${typedNote} ${backendNote}`,
  );
  const tools = [
    ...(input.tools ?? []).map(({ name, description, parameters }) => ({
      type: 'function',
      name,
      description,
      ...strictFunction(parameters, functionStrict),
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
  const voice = input.voice ?? defaultVoice('gpt-live', input.language);
  const { provider, speechEagerness } = gptConnectionOptions(input.options);
  const { store, safety_identifier } = provider ?? {};
  return {
    type: gptProviderEvents.startSession,
    session: {
      model: input.model,
      instructions: withNote(input.instructions, voiceNote),
      ...(input.model === 'gpt-live-1.2' && speechEagerness !== undefined
        ? { speech_eagerness: speechEagerness }
        : {}),
      ...(store === undefined ? {} : { store }),
      ...(safety_identifier === undefined ? {} : { safety_identifier }),
      ...(voice ? { audio: voiceOutput(voice) } : {}),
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
