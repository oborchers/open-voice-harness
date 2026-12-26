import type { ClientLink, HearingCapture, HearingPcm, Session } from '@ovh/core/contracts';
import type { Store } from '@ovh/core';

export function captureBrowserOutput(
  options: { store: Store; hearingCapture?: HearingCapture | undefined },
  session: Session,
  control: HearingPcm,
  link: ClientLink,
): void {
  if (!link.localBrowser || !options.hearingCapture) return;
  const { clientGen, providerGen, playbackEpoch, frame, rate, timeMs, pcm } = control;
  options.hearingCapture.write(session.id, {
    clientGen,
    providerGen,
    playbackEpoch,
    frame,
    rate,
    timeMs,
    pcm,
    source: 'webrtc-track',
    receivedAtMs: options.store.voice.now(),
  });
}
