import type { DeviceState } from '../client/ports';
import { observeTrack } from './device-state';
import type { DeviceContext } from './device-context';
import { updateDucking } from './device-detector';

export async function openMicrophone(c: DeviceContext): Promise<void> {
  const stream = await c.environment.microphone();
  if (c.closed) stream.getTracks().forEach((track) => track.stop());
  else c.stream = stream;
}
export function attach(c: DeviceContext, stream: MediaStream): void {
  c.source?.disconnect();
  c.source = c.context.createMediaStreamSource(stream);
  c.source.connect(c.player!);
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
export function lostCapture(c: DeviceContext): boolean {
  return (
    c.capturing &&
    !c.stream
      ?.getAudioTracks()
      .some((track) => track.readyState === 'live' && (!track.muted || c.muted || c.settling()))
  );
}
