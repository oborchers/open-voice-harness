import {
  diagnosticPreview,
  type BrowserDiagnosticBatch,
  type Clock,
  type RuntimeFailure,
  type SecretAudit,
  type SessionId,
} from '../contracts';
import { BrowserDiagnostics } from './browser';
import { RuntimeFailures } from './failures';
import type { DiagnosticsKernel, DiagnosticsOptions } from './ports';

export class Diagnostics {
  private readonly failures: RuntimeFailures;
  private readonly browser: BrowserDiagnostics;

  constructor(
    private readonly kernel: DiagnosticsKernel,
    clock: Clock,
    private readonly options: DiagnosticsOptions,
  ) {
    this.browser = new BrowserDiagnostics(kernel, clock);
    this.failures = new RuntimeFailures(
      (id, seq) => kernel.incrementEventCount(id, seq, 'runtime.failure'),
      clock,
      options.logFailure,
    );
  }

  browserDiagnostics(batch: BrowserDiagnosticBatch): number {
    return this.browser.record(batch);
  }

  runtimeFailure(id: SessionId, failure: RuntimeFailure): void {
    this.failures.record(
      id,
      failure,
      (data) =>
        this.kernel.transaction(() =>
          this.kernel.append(this.kernel.session(id), 'runtime.failure', 'runtime', [id], data),
        ).seq,
    );
  }
  diagnostic(
    id: SessionId,
    type: string,
    data: Record<string, unknown>,
    field: string,
    text: string,
  ): void {
    const clean = this.options.scrub?.text(text) ?? text;
    const preview = diagnosticPreview(clean);
    this.kernel.transaction(() => {
      const session = this.kernel.findSession(id);
      if (!session) return;
      const event = this.kernel.append(session, type, 'diagnostic', [id], {
        ...data,
        [field]: preview,
        ...(preview === clean ? {} : { truncated: true }),
      });
      if (preview === clean) return;
      let part = 0;
      for (let offset = 0; offset < clean.length; offset += 512)
        this.kernel.append(session, 'diagnostic.text', 'diagnostic', [id], {
          eventSeq: event.seq,
          part: part++,
          text: clean.slice(offset, offset + 512),
        });
    });
  }
  auditSecret(id: SessionId, data: SecretAudit): void {
    this.kernel.transaction(() =>
      this.kernel.append(this.kernel.session(id), 'secret.updated', 'settings', [id], data),
    );
  }
}
