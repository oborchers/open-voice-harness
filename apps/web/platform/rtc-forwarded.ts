import type { AudioControl, RtcEventChannel, Scheduler } from '@ovh/core/contracts';
import { RtcFirstSound } from './rtc-first-sound';
import { RtcProviderChannel } from './rtc-provider-channel';

export interface ForwardedPorts {
  scheduler: Scheduler;
  now(this: void): number;
  send(control: AudioControl): void;
  generations(): { clientGen: number; providerGen: number; playbackEpoch: number };
  mute(muted: boolean): void;
  /** The connection to the provider cannot go on. */
  failed(): void;
}

/** What a peer needs when the server operates the provider's data channel through the page. */
export function forwardedCall(
  peer: RTCPeerConnection,
  events: RtcEventChannel,
  ports: ForwardedPorts,
) {
  const firstSound = new RtcFirstSound({
    scheduler: ports.scheduler,
    sender: () => peer.getSenders().find((sender) => sender.track?.kind === 'audio'),
    failed: () => ports.failed(),
  });
  const provider = new RtcProviderChannel(peer, events, {
    scheduler: ports.scheduler,
    now: ports.now,
    forward: (data, more) =>
      ports.send({
        type: 'provider_event',
        ...ports.generations(),
        connection: events.connection,
        data,
        ...(more ? { more } : {}),
      }),
    mute: (muted) => {
      ports.mute(muted);
      if (!muted) firstSound.starts();
    },
    silent: () => ports.failed(),
  });
  return { provider, firstSound };
}
