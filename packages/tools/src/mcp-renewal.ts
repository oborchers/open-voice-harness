// A failed renewal is tried again after this pause. The current access stays in use meanwhile.
const retryPauseMs = 30000;

/**
 * Renews a sign-in ahead of its expiry, so that no request waits for the provider or fails during a
 * short outage of it. Only a request starts a renewal: an unused server is never kept signed in.
 */
export class McpRenewal {
  private running = false;
  private retryAt = 0;
  constructor(private readonly now: () => number) {}

  /** Starts `renew` in the last third of the lifetime, one at a time, and never waits for it. */
  start(expiresAt: number, lifetimeMs: number, renew: () => Promise<unknown>): void {
    const left = expiresAt - this.now();
    // An expired access is left to the refusal of the server, which the request then waits for.
    if (this.running || this.now() < this.retryAt || left <= 0 || left > lifetimeMs / 3) return;
    this.running = true;
    void renew()
      .catch(() => {
        this.retryAt = this.now() + retryPauseMs;
      })
      .finally(() => {
        this.running = false;
      });
  }
}
