import { FakeLive, liveAdapterDefinitions } from '@ovh/live';
import type { AudioPacket, LiveEvent, RegisteredLiveAdapter } from '@ovh/core/contracts';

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

/** A `relay` adapter next to the fake one, so a browser sends and plays its PCM audio. */
export function relayDefinition(create: () => RelayLive): RegisteredLiveAdapter {
  const fake = liveAdapterDefinitions().find(({ descriptor }) => descriptor.id === 'fake')!;
  return {
    ...fake,
    descriptor: { ...fake.descriptor, id: 'relay' },
    select(input) {
      const selection = fake.select(input);
      return { ...selection, resolved: { ...selection.resolved, transport: 'websocket' }, create };
    },
  };
}
