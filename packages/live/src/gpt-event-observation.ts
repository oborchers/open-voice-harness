import type { LiveEvent } from '@ovh/core/contracts';
import { gptProviderEvents } from './provider-events';
import { gptTranscript, object, text } from './protocol';

export const transcriptEvents: readonly string[] = [
  gptProviderEvents.inputTranscriptDelta,
  gptProviderEvents.outputTranscriptDelta,
];

const lifecycle = new Set<string>([
  gptProviderEvents.speechStarted,
  gptProviderEvents.speechStopped,
  gptProviderEvents.responseCreated,
  gptProviderEvents.responseDone,
  gptProviderEvents.responseCompleted,
  gptProviderEvents.responseFailed,
  gptProviderEvents.responseCancelled,
  gptProviderEvents.responseIncomplete,
  gptProviderEvents.delegationCreated,
]);

/** Record received events only. Realtime speech boundaries are not guaranteed by Live. */
export function observeGptEvent(
  frame: Record<string, unknown>,
  providerGen: number,
  emit: (event: Extract<LiveEvent, { type: 'providerEvent' }>) => void,
): void {
  const nested = frame['type'] === gptProviderEvents.responseEvent;
  const event = nested ? object(frame['event']) : frame;
  const eventType = text(event['type']);
  if (!lifecycle.has(eventType)) return;
  const response = object(event['response']);
  const responseId = text(response['id']) || text(event['response_id']);
  const delegationId = text(frame['delegation_id']) || text(object(frame['delegation'])['id']);
  const providerEventId = text(frame['event_id']);
  const status = text(response['status']);
  const timing = gptTranscript('', event, providerGen).providerTiming;
  emit({
    type: 'providerEvent',
    providerGen,
    eventType,
    ...(providerEventId ? { providerEventId } : {}),
    ...(responseId ? { responseId } : {}),
    ...(delegationId ? { delegationId } : {}),
    ...(status ? { status } : {}),
    ...(timing ? { providerTiming: timing } : {}),
  });
}
