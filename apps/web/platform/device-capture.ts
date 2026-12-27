import type { AudioPaths, DeviceState } from '../client/ports';
import { observeTrack } from './device-state';
import type { DeviceContext } from './device-context';
import { updateDucking } from './device-detector';

export async function openMicrophone(c: DeviceContext): Promise<void> {
  const generation = c.captureGeneration;
  const stream = await c.environment.microphone();
  // A hangup that came first wants no microphone, also while its last sound still plays.
  if (c.closed || generation !== c.captureGeneration)
    return stream.getTracks().forEach((track) => track.stop());
  c.stream = stream;
  c.events.startup?.('microphone_opened');
}
export function attach(c: DeviceContext, stream: MediaStream): void {
  c.source?.disconnect();
  c.source = c.context.createMediaStreamSource(stream);
  c.source.connect(c.processor!);
  stream.getAudioTracks().forEach((track) => {
    track.enabled = !c.muted && !c.awaitingProvider;
    track.onmute = track.onunmute = () => {
      if (c.stream === stream && !c.closed) c.events.state(c.state());
    };
    track.onended = () => {
      if (c.stream === stream && !c.closed) {
        c.events.state(c.state());
        changeDevice(c, 'track_ended');
      }
    };
    observeTrack(track, c.events);
  });
}
export function changeDevice(
  c: DeviceContext,
  reason: NonNullable<DeviceState['deviceChangeReason']>,
): void {
  if (!c.capturing || c.closed || c.tapForCapture) return;
  const generation = ++c.captureGeneration;
  c.recovering = c.recovering
    .then(async () => {
      if (generation !== c.captureGeneration) return;
      await replaceCapture(c, generation, reason);
    })
    .catch(() => {
      // A temporary missing device must not destroy the conversation. A later
      // devicechange or context resume retries capture without a provider restart.
      if (generation === c.captureGeneration)
        c.events.state({ ...c.state(), microphoneReason: 'device_change_failed' });
    });
}
export async function replaceCapture(
  c: DeviceContext,
  generation: number,
  reason: NonNullable<DeviceState['deviceChangeReason']>,
  request = c.environment.microphone(),
): Promise<void> {
  const next = await request;
  c.pendingStream = next;
  try {
    if (generation !== c.captureGeneration) return;
    if (!next.getAudioTracks().some((track) => track.readyState === 'live'))
      throw new Error('No live microphone');
    // Set before the sender swap, so that a muted call never leaks a moment of sound.
    c.updateCaptureTracks(next);
    await c.rtc?.replaceMicrophone(next);
    // A successful sender swap owns this track even when a newer request is
    // queued. Keep it alive until that request succeeds; only shutdown discards it.
    if (!c.capturing || c.closed) return;
    const previous = c.stream;
    c.stream = next;
    c.pendingStream = undefined;
    attach(c, next);
    c.log.microphone.replaced(reason);
    previous?.getTracks().forEach((track) => track.stop());
    await Promise.all([c.routeContext(), c.rtc?.routeOutput()]);
    await updateDucking(c);
    if (generation !== c.captureGeneration) return;
    c.events.state({
      ...c.state(),
      deviceChangeReason: reason,
      previousDevice: previous ? 'audioinput' : 'none',
      nextDevice: 'audioinput',
    });
  } finally {
    if (c.pendingStream === next) {
      c.pendingStream = undefined;
      next.getTracks().forEach((track) => track.stop());
    }
  }
}
export function captureState(c: DeviceContext): AudioPaths['capture'] {
  if (!c.capturing) return 'running';
  const live = c.stream?.getAudioTracks().filter((track) => track.readyState === 'live') ?? [];
  if (!live.length) return 'ended';
  return live.some((track) => !track.muted) ? 'running' : 'silent';
}
/** Only another microphone helps. A muted caller's silent one is as it should be. */
export function lostCapture(c: DeviceContext): boolean {
  const state = captureState(c);
  return state === 'ended' || (state === 'silent' && !c.muted);
}
