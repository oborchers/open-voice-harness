import type { BrowserDiagnosticBatch, Clock } from '../contracts';
import type { DiagnosticsKernel } from './ports';

/** A browser cannot turn a noisy device into an unbounded session log. */
export class BrowserDiagnostics {
  private minute = -1;
  private readonly counts = new Map<string, number>();
  constructor(
    private readonly kernel: DiagnosticsKernel,
    private readonly clock: Clock,
  ) {}

  record(batch: BrowserDiagnosticBatch): number {
    const minute = Math.floor(Date.parse(this.clock.now()) / 60_000);
    if (minute !== this.minute) {
      this.minute = minute;
      this.counts.clear();
    }
    const count = this.counts.get(batch.sessionId) ?? 0;
    if (count + batch.events.length > 120) return 0;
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
