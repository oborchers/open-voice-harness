import type {
  ClientLink,
  HearingCapture,
  HearingPcm,
  LiveEvent,
  ResolvedLive,
  Session,
} from '@ovh/core/contracts';
import type { Store } from '@ovh/core';

export interface CaptureOptions {
  hearingCapture?: HearingCapture | undefined;
  resolved: Pick<ResolvedLive, 'transport'>;
}

export function captureRelayOutput(
  options: CaptureOptions,
  session: Session,
  event: Extract<LiveEvent, { type: 'audio' }>,
  receivedAtMs: number,
): void {
  if (!options.hearingCapture || options.resolved.transport === 'webrtc') return;
  options.hearingCapture.write(session.id, {
    source: 'relay',
    providerGen: event.providerGen,
    clientGen: session.clientGen,
    playbackEpoch: session.playbackEpoch,
    receivedAtMs,
    rate: 24000,
    pcm: event.audio,
    sourceSegment: event.segment,
    sourcePosition: event.position,
    ...(event.responseId === undefined ? {} : { responseId: event.responseId }),
    ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
  });
}

export function captureBrowserOutput(
  options: CaptureOptions & { store: Store },
  session: Session,
  control: HearingPcm,
  link: ClientLink,
): void {
  if (!link.localBrowser || !options.hearingCapture) return;
  const {
    clientGen,
    providerGen,
    playbackEpoch,
    frame,
    rate,
    timeMs,
    sourceSegment,
    sourcePosition,
    pcm,
  } = control;
  options.hearingCapture.write(session.id, {
    clientGen,
    providerGen,
    playbackEpoch,
    frame,
    rate,
    timeMs,
    pcm,
    ...(sourceSegment === undefined ? {} : { sourceSegment }),
    ...(sourcePosition === undefined ? {} : { sourcePosition }),
    source: options.resolved.transport === 'webrtc' ? 'webrtc-track' : 'worklet',
    receivedAtMs: options.store.voice.now(),
  });
}
