import { geminiProviderKeys } from './provider-events';
import { LiveConnectionRejected } from '@ovh/core/contracts';
import type { LiveConnect, LiveEvent, ProfileText } from '@ovh/core/contracts';
import {
  assertLiveInstructionLimit,
  geminiInstructionLimit,
  startupInstructionBudget,
} from './instruction-budget';

/** Validate a connection request and return the model's instruction limit. */
export function geminiConnectLimit(input: LiveConnect): number | undefined {
  if (!input.model) throw new LiveConnectionRejected('Gemini requires a model');
  if (input.hostedTools?.length || input.options !== undefined)
    throw new LiveConnectionRejected('Gemini supports local tools only');
  const limit = geminiInstructionLimit(input.model);
  if (limit !== undefined)
    assertLiveInstructionLimit(
      'gemini-live',
      input.instructions + (input.historyBoundary ?? ''),
      startupInstructionBudget('gemini-live', limit, input.tools ?? [], input.contextRenewalRatio),
    );
  return limit;
}

/** Split PCM16 audio into packets of at most one second, as the relay's AudioHeader requires. */
export function geminiPcmChunks(value: string): string[] {
  const raw = atob(value);
  if (!raw.length || raw.length % 2) throw new Error('Invalid Gemini PCM');
  const chunks: string[] = [];
  for (let offset = 0; offset < raw.length; offset += 48000)
    chunks.push(raw.slice(offset, offset + 48000));
  return chunks;
}

export function geminiSteerResult(
  providerGen: number,
  sequence: number,
  instruction: ProfileText,
  context: { interruptionId: string; responseId: string | null } | undefined,
  transportResult: 'accepted' | 'rejected' | 'unavailable',
): Extract<LiveEvent, { type: 'steerResult' }> {
  return {
    type: 'steerResult',
    providerGen,
    interruptionId: context?.interruptionId ?? null,
    responseId: context?.responseId ?? null,
    eventId: `steer_${sequence}`,
    instruction,
    bytes: new TextEncoder().encode(instruction).length,
    transportResult,
    providerAcceptance: 'unknown',
  };
}

export function geminiOutputTurn(
  providerGen: number,
  responseId: string,
  startPosition: number,
  endPosition: number,
  interrupted: boolean,
): Extract<LiveEvent, { type: 'outputTurn' }> {
  return { type: 'outputTurn', providerGen, responseId, startPosition, endPosition, interrupted };
}

export function geminiAudioEvent(
  providerGen: number,
  chunk: string,
  place: { segment: number; position: number; responseId: string; turnId: number },
): Extract<LiveEvent, { type: 'audio' }> {
  return { type: 'audio', providerGen, ...place, audio: btoa(chunk), attribution: 'unknown' };
}

type ObservedType = 'outputInterrupted' | 'outputStarted' | 'outputEnded' | 'userActivity';

export function geminiObserved(
  type: ObservedType,
  providerGen: number,
): Extract<LiveEvent, { type: ObservedType }> {
  return { type, providerGen, observation: 'observed' } as Extract<
    LiveEvent,
    { type: ObservedType }
  >;
}

export function geminiClosed(
  providerGen: number,
  reason: string,
  closeCode?: number,
): Extract<LiveEvent, { type: 'closed' }> {
  return { type: 'closed', providerGen, reason, ...(closeCode === undefined ? {} : { closeCode }) };
}

export function geminiUsageEvent(
  providerGen: number,
  usage: Omit<Extract<LiveEvent, { type: 'usage' }>, 'type' | 'providerGen'>,
): Extract<LiveEvent, { type: 'usage' }> {
  return { type: 'usage', providerGen, ...usage };
}

export function geminiTextFrame(text: string): object {
  return { [geminiProviderKeys.realtimeInput]: { text } };
}

export function geminiAudioFrame(data: string): object {
  return {
    [geminiProviderKeys.realtimeInput]: { audio: { data, mimeType: 'audio/pcm;rate=16000' } },
  };
}

export function geminiActivityFrame(speaking: boolean): object {
  return {
    [geminiProviderKeys.realtimeInput]: speaking ? { activityStart: {} } : { activityEnd: {} },
  };
}
