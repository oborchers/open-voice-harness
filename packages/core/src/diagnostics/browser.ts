import type { BrowserDiagnosticBatch, Clock } from '../contracts';
import type { DiagnosticsKernel } from './ports';

export class BrowserDiagnosticRateLimit extends Error {
  constructor(readonly retryAfterSeconds: number) {
    super('Browser diagnostic rate limit');
  }
}

/** A browser cannot turn a noisy device into an unbounded session log. */
export class BrowserDiagnostics {
  private minute = -1;
  private readonly counts = new Map<string, number>();
  constructor(
    private readonly kernel: DiagnosticsKernel,
    private readonly clock: Clock,
  ) {}

  record(batch: BrowserDiagnosticBatch): number {
    const now = Date.parse(this.clock.now());
    const minute = Math.floor(now / 60_000);
    if (minute !== this.minute) {
      this.minute = minute;
      this.counts.clear();
    }
    const count = this.counts.get(batch.sessionId) ?? 0;
    if (count + batch.events.length > 120)
      throw new BrowserDiagnosticRateLimit(Math.ceil((60_000 - (now % 60_000)) / 1000));
    this.kernel.transaction(() => {
      const session = this.kernel.session(batch.sessionId);
      for (const event of batch.events)
        this.kernel.append(session, `browser.${event.kind}`, 'diagnostic', [batch.sessionId], {
          ...event,
          clientGen: batch.clientGen,
          batchId: batch.id,
        });
    });
    this.counts.set(batch.sessionId, count + batch.events.length);
    return batch.events.length;
  }
}
