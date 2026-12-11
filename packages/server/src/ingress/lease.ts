import type { ClientLease, ClientLink } from '@ovh/core/contracts';

/** Socket ownership after the persistent generation claim succeeds. */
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
