import type { Store } from '@ovh/core';
import type { AudioHeader, AudioPacket, LiveAdapter, SessionId } from '@ovh/core/contracts';

/** Holds the caller's audio while a sleeping provider wakes, then hands it to the new session. */
export class WakeInput {
  private readonly queue: AudioPacket[] = [];
  private samples = 0;
  private origin: Pick<AudioHeader, 'clientGen' | 'providerGen' | 'playbackEpoch'> | undefined;
  constructor(
    private readonly options: {
      store: Store;
      id: SessionId;
      live: LiveAdapter;
      bufferSeconds: number;
    },
  ) {}
  /** Keeps the generations under which the browser recorded the audio of this wake. */
  open(): void {
    const session = this.options.store.session(this.options.id);
    this.origin = {
      clientGen: session.clientGen,
      providerGen: session.providerGen,
      playbackEpoch: session.playbackEpoch,
    };
  }
  /** Whether the packet was taken over, so the caller must not forward it. */
  input(packet: AudioPacket, waking: boolean): boolean {
    if (!this.origin) return false;
    const o = this.options,
      h = packet.header;
    const current = o.store.accepts(o.id, {
      clientGen: h.clientGen,
      providerGen: h.providerGen,
      playbackEpoch: h.playbackEpoch,
    });
    const source =
      h.clientGen === this.origin.clientGen &&
      h.providerGen === this.origin.providerGen &&
      h.playbackEpoch === this.origin.playbackEpoch;
    if (!current && !source) return true;
    if (!waking) {
      if (current) {
        this.origin = undefined;
        return false;
      }
      this.forward(packet);
      return true;
    }
    const limit = o.bufferSeconds * 24000;
    if (this.samples + packet.samples.length > limit) {
      o.store.recordEvent(o.id, 'wake.input_overflow', { samples: packet.samples.length });
      return true;
    }
    this.samples += packet.samples.length;
    this.queue.push(packet);
    return true;
  }
  flush(): void {
    for (const packet of this.queue) this.forward(packet);
    this.queue.length = this.samples = 0;
  }
  clear(): void {
    this.origin = undefined;
    this.queue.length = this.samples = 0;
  }
  private forward(packet: AudioPacket): void {
    const o = this.options,
      session = o.store.session(o.id);
    if (
      !o.live.sendAudio({
        ...packet,
        header: {
          ...packet.header,
          providerGen: session.providerGen,
          playbackEpoch: session.playbackEpoch,
        },
      })
    )
      o.store.recordEvent(o.id, 'wake.input_rejected', { samples: packet.samples.length });
  }
}
