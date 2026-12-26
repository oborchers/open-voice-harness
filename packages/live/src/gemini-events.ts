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
): Extract<LiveEvent, { type: 'closed' }> {
  return { type: 'closed', providerGen, reason };
}
