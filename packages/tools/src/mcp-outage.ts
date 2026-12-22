import type { JsonValue, McpRuntime } from '@ovh/core/contracts';

/** The pause between two attempts to reach a server that refused the last one. */
const firstDelay = 5000;
/** A call that waits for the server to return checks less often the longer it stays away. */
const maxDelay = 30000;

const connectFailures = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPROTO',
  'FailedToOpenSocket',
]);
const certificateFailure = /CERT|^UNABLE_TO_|^ERR_TLS_/;

/** A request that provably never left: the connection, name lookup or TLS handshake failed. */
export class McpUnreachable extends Error {}

/** Reads the code of a fetch failure. Message texts prove nothing. */
export function neverSent(error: unknown): boolean {
  const { code, cause } = (error ?? {}) as { code?: unknown; cause?: { code?: unknown } };
  return [code, cause?.code].some(
    (value) =>
      typeof value === 'string' && (connectFailures.has(value) || certificateFailure.test(value)),
  );
}

export function unreachableResult(server: string): Record<string, JsonValue> {
  return {
    status: 'failed',
    reason: 'server_unreachable',
    server,
    delivery: 'not_sent',
    message: `Server ${server} is not reachable. Nothing was sent.`,
  };
}

interface Outage {
  retryAt: number;
  delay: number;
  check: () => Promise<void>;
  cancel?: (() => void) | undefined;
}

/**
 * The servers that could not be reached. Without a watcher nothing runs in the background:
 * the next call after the pause is the next attempt. A watcher, such as a running voice call,
 * has each server checked until it answers again.
 */
export class McpOutages {
  private readonly servers = new Map<string, Outage>();
  private readonly watchers = new Set<(server: string) => void>();
  constructor(private readonly runtime: Pick<McpRuntime, 'now' | 'scheduler'>) {}
  down(server: string): boolean {
    return this.servers.has(server);
  }
  /** True while the last failure is too recent for another attempt. */
  held(server: string): boolean {
    return this.runtime.now() < (this.servers.get(server)?.retryAt ?? 0);
  }
  lost(server: string, check: () => Promise<void>): void {
    const retryAt = this.runtime.now() + firstDelay;
    const outage = this.servers.get(server);
    if (outage) outage.retryAt = retryAt;
    else this.servers.set(server, { retryAt, delay: firstDelay, check });
    this.schedule(server);
  }
  /** The server answered. Tells the watchers once per outage. */
  reached(server: string): boolean {
    if (!this.forget(server)) return false;
    for (const watcher of this.watchers) watcher(server);
    return true;
  }
  forget(server: string): boolean {
    this.servers.get(server)?.cancel?.();
    return this.servers.delete(server);
  }
  watch(watcher: (server: string) => void): () => void {
    this.watchers.add(watcher);
    for (const server of this.servers.keys()) this.schedule(server);
    return () => {
      this.watchers.delete(watcher);
      if (this.watchers.size) return;
      for (const outage of this.servers.values()) {
        outage.cancel?.();
        outage.cancel = undefined;
        outage.delay = firstDelay;
      }
    };
  }
  private schedule(server: string): void {
    const outage = this.servers.get(server);
    if (!outage || outage.cancel || !this.watchers.size) return;
    outage.cancel = this.runtime.scheduler.after(outage.delay, () => {
      outage.delay = Math.min(maxDelay, outage.delay * 2);
      void outage.check().finally(() => {
        outage.cancel = undefined;
        this.schedule(server);
      });
    });
  }
}
