import type { AudioControl, RtcEventChannel, Scheduler, ToolResultRef } from '@ovh/core/contracts';
import { RtcCut } from './rtc-cut';
import { RtcFirstSound } from './rtc-first-sound';
import { RtcProviderChannel } from './rtc-provider-channel';

export interface ForwardedPorts {
  scheduler: Scheduler;
  now(this: void): number;
  send(control: AudioControl): void;
  generations(): { clientGen: number; providerGen: number; playbackEpoch: number };
  mute(muted: boolean): void;
  microphone(action: 'paused' | 'released', reason: string): void;
  /** The provider's output start, as the data channel delivers it. */
  announced(): void;
  delayEstimate(stats: RTCStatsReport): number | undefined;
  /** The connection to the provider cannot go on. */
  failed(): void;
}

/**
 * What a call needs beyond its media when the server operates the provider's data channel through
 * the page. It lasts over several peers; one without such a channel only gets closed.
 */
export class RtcForwarded {
  private provider: RtcProviderChannel | undefined;
  private first: RtcFirstSound | undefined;
  private cut: RtcCut | undefined;
  private speaking = false;

  constructor(private readonly ports: ForwardedPorts) {}

  /** Whether the current peer forwards the provider's data channel. */
  get active(): boolean {
    return this.provider !== undefined;
  }

  /** `interruptible`: the page can hear the user itself, so it may hold the microphone back. */
  open(peer: RTCPeerConnection, events: RtcEventChannel, interruptible: boolean): void {
    const failed = () => {
      if (this.provider === provider) this.ports.failed();
    };
    const first = interruptible
      ? new RtcFirstSound(
          {
            scheduler: this.ports.scheduler,
            sender: () => peer.getSenders().find((sender) => sender.track?.kind === 'audio'),
            failed,
            changed: this.ports.microphone.bind(this.ports),
          },
          this.speaking,
        )
      : undefined;
    const cut = new RtcCut({
      scheduler: this.ports.scheduler,
      now: this.ports.now,
      mute: this.ports.mute.bind(this.ports),
      delayEstimate: async () => this.ports.delayEstimate(await peer.getStats()),
    });
    const provider = new RtcProviderChannel(peer, events, {
      scheduler: this.ports.scheduler,
      now: this.ports.now,
      forward: (data, more) =>
        this.ports.send({
          type: 'provider_event',
          ...this.ports.generations(),
          connection: events.connection,
          data,
          ...(more ? { more } : {}),
        }),
      mute: (muted) => {
        if (muted) return cut.interrupted();
        this.ports.announced();
        cut.resumed();
        first?.starts();
      },
      silent: failed,
    });
    this.cut = cut;
    this.first = first;
    this.provider = provider;
  }
  /** A command that names a tool result is answered with whether it left the page. */
  command(data?: string, toolResult?: ToolResultRef): void {
    const sent = this.provider?.command(data) ?? false;
    if (toolResult)
      this.ports.send({
        type: 'tool_result_sent',
        ...this.ports.generations(),
        toolResult,
        sent,
      });
  }
  /** What the page's own speech detection hears. */
  heard(speaking: boolean): void {
    this.speaking = speaking;
    this.first?.voice(speaking);
  }
  sound(playing: boolean): void {
    this.first?.sound(playing);
  }
  replaceMicrophone(replace: () => Promise<void>): Promise<void> {
    return this.first ? this.first.whileReleased(replace) : replace();
  }
  close(peer: RTCPeerConnection, replaced: boolean): void {
    const provider = this.provider;
    this.provider = undefined;
    this.first?.close();
    this.first = undefined;
    this.cut?.close();
    this.cut = undefined;
    const close = () => peer.close();
    if (!provider) close();
    else if (replaced) provider.replaced(close);
    else provider.hangUp(close);
  }
}
