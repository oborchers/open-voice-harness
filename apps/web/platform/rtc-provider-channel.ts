import type { RtcEventChannel, Scheduler } from '@ovh/core/contracts';

// The server sends a sign every few seconds while it holds the call.
const SERVER_SILENCE_MS = 10_000;
const TICK_MS = 1000;
// A longer hole between two ticks means the scripts stood still, so the count starts again.
const SCRIPT_PAUSE_MS = 3000;
const CLOSE_GRACE_MS = 2000;
// One control frame holds 64 KiB, also when every character needs six bytes.
const PART_CHARS = 10_000;

export interface ProviderChannelPorts {
  scheduler: Scheduler;
  now(this: void): number;
  forward(data: string, more: boolean): void;
  mute(muted: boolean): void;
  /** The server is gone. The page gives up the provider's session on its own. */
  silent(): void;
}

/**
 * A data channel that the server operates. The page passes every message on unchanged and sends
 * what the server returns. It acts itself only where waiting for the server would be too late.
 */
export class RtcProviderChannel {
  private readonly own: RTCDataChannel;
  private readonly channels: RTCDataChannel[] = [];
  private cancel: (() => void) | undefined;
  private heard: number;
  private ticked: number;

  constructor(
    peer: RTCPeerConnection,
    private readonly config: RtcEventChannel,
    private readonly ports: ProviderChannelPorts,
  ) {
    this.heard = this.ticked = ports.now();
    this.own = peer.createDataChannel(config.label);
    this.listen(this.own);
    // The provider may answer on a channel of its own with the same label.
    peer.ondatachannel = (event) => this.listen(event.channel);
    this.watch();
  }
  private listen(channel: RTCDataChannel): void {
    this.channels.push(channel);
    channel.binaryType = 'arraybuffer';
    channel.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) =>
      this.receive(typeof data === 'string' ? data : new TextDecoder().decode(data));
  }
  private receive(data: string): void {
    // An interrupted answer keeps arriving for a second.
    if (data.includes(this.config.mute)) this.ports.mute(true);
    else if (data.includes(this.config.unmute)) this.ports.mute(false);
    for (let start = 0; start < data.length; start += PART_CHARS)
      this.ports.forward(data.slice(start, start + PART_CHARS), start + PART_CHARS < data.length);
  }
  /** Whether the message left on the data channel. */
  command(data?: string): boolean {
    this.heard = this.ports.now();
    return data !== undefined && this.own.readyState === 'open' && this.send(data);
  }
  /** A refused message, such as one above the negotiated size, must not end the call. */
  private send(data: string): boolean {
    try {
      this.own.send(data);
      return true;
    } catch (error) {
      console.warn('Data channel message refused', error);
      return false;
    }
  }
  private watch(): void {
    this.cancel = this.ports.scheduler.after(TICK_MS, () => {
      const now = this.ports.now();
      if (now - this.ticked > SCRIPT_PAUSE_MS) this.heard = now;
      this.ticked = now;
      if (now - this.heard >= SERVER_SILENCE_MS) this.ports.silent();
      else this.watch();
    });
  }
  private detach(): void {
    this.cancel?.();
    this.cancel = undefined;
    for (const channel of this.channels) channel.onmessage = null;
  }
  /** A new peer takes over the same session. */
  replaced(close: () => void): void {
    this.detach();
    close();
  }
  /** Ends the provider's session. The peer closes once that had a chance to leave. */
  hangUp(close: () => void): void {
    this.detach();
    if (this.own.readyState !== 'open') return close();
    this.own.send(this.config.farewell);
    let closed = false;
    const once = () => {
      if (closed) return;
      closed = true;
      cancel();
      close();
    };
    const cancel = this.ports.scheduler.after(CLOSE_GRACE_MS, once);
    this.own.onclose = once;
  }
}
