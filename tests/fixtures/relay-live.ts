import { FakeLive } from '@ovh/live';
import type { AudioPacket, LiveEvent } from '@ovh/core/contracts';

/**
 * A scripted provider whose PCM audio passes through the server, as Gemini's does. It records the
 * frames it received and is ready on connect.
 */
export class RelayLive extends FakeLive {
  readonly audio: AudioPacket[] = [];
  constructor() {
    super();
    // Without negotiation the server takes the relay path.
    Object.defineProperty(this, 'negotiate', { value: undefined, writable: true });
  }
  override subscribe(listener: (event: LiveEvent) => void): () => void {
    return super.subscribe((event) =>
      listener(
        event.type === 'rtc.offer_requested'
          ? { type: 'ready', providerGen: event.providerGen }
          : event,
      ),
    );
  }
  override sendAudio(frame: AudioPacket): boolean {
    if (!this.accepts(frame.header.providerGen)) return false;
    this.audio.push(frame);
    return true;
  }
}
