import { FakeLive } from '@ovh/live';
import type { LiveEvent } from '@ovh/core/contracts';

/** A scripted provider that is ready on connect, so a test needs no WebRTC offer. */
export class RelayLive extends FakeLive {
  override subscribe(listener: (event: LiveEvent) => void): () => void {
    return super.subscribe((event) =>
      listener(
        event.type === 'rtc.offer_requested'
          ? { type: 'ready', providerGen: event.providerGen }
          : event,
      ),
    );
  }
}
