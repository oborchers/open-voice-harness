import type { Scheduler } from '@ovh/core/contracts';
import type { DeviceEvents } from '../client/ports';

/** Bound initial connection and persistent radio loss, without polling. */
export class RtcConnection {
  private cancel: (() => void) | undefined;
  constructor(
    private readonly peer: RTCPeerConnection,
    private readonly scheduler: Scheduler,
    private readonly events: Pick<DeviceEvents, 'startup' | 'mediaReady'>,
    private readonly failed: () => void,
  ) {
    peer.onconnectionstatechange = () => {
      if (peer.connectionState === 'connected') {
        this.clear();
        events.startup?.('peer_connected');
        events.mediaReady?.();
      } else if (peer.connectionState === 'failed') failed();
      else if (peer.connectionState === 'disconnected') this.wait();
    };
  }
  wait(): void {
    if (this.cancel) return;
    this.cancel = this.scheduler.after(10_000, () => {
      this.cancel = undefined;
      if (this.peer.connectionState === 'connected') return;
      this.events.startup?.('peer_connect_timeout');
      this.failed();
    });
  }
  private clear(): void {
    this.cancel?.();
    this.cancel = undefined;
  }
  close(): void {
    this.clear();
    this.peer.onconnectionstatechange = null;
  }
}
