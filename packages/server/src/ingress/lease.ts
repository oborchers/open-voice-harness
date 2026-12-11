import type { ClientLease, ClientLink } from '@ovh/core/contracts';

/** Part A: transient last-connection-wins. Durable resumption implements this port later. */
export class LastClient implements ClientLease {
  current: ClientLink | undefined;
  attach(link: ClientLink): void {
    const previous = this.current;
    this.current = link;
    previous?.close();
  }
  detach(link: ClientLink): boolean {
    if (link !== this.current) return false;
    this.current = undefined;
    return true;
  }
}
