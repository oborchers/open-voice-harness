import type { AudioWelcome, BrowserDiagnostic, BrowserDiagnosticBatch } from '@ovh/core/contracts';
import { browserScheduler } from './network';

export type BrowserObservation = Omit<BrowserDiagnostic, 'at'>;
interface Environment {
  now(): number;
  uuid(): string;
  online(): boolean;
  read(): unknown;
  save(batches: BrowserDiagnosticBatch[]): void;
  send(batch: BrowserDiagnosticBatch): Promise<{ status: number; retryAfterMs?: number }>;
  beacon(batch: BrowserDiagnosticBatch): void;
  after(ms: number, work: () => void): () => void;
}
const storageKey = 'ovh.browserDiagnostics';
function storage(batches?: BrowserDiagnosticBatch[]): BrowserDiagnosticBatch[] {
  try {
    if (batches) sessionStorage.setItem(storageKey, JSON.stringify(batches));
    else return JSON.parse(sessionStorage.getItem(storageKey) ?? '[]') as BrowserDiagnosticBatch[];
  } catch {
    // Storage is optional; the bounded queue still survives a network outage in this page.
  }
  return [];
}
const environment: Environment = {
  now: Date.now,
  uuid: () => crypto.randomUUID(),
  online: () => navigator.onLine,
  read: () => storage(),
  save: (batches) => {
    storage(batches);
  },
  async send(batch) {
    const response = await fetch('/v1/browser-diagnostics', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(batch),
      keepalive: true,
    });
    const retrySeconds = Number(response.headers.get('Retry-After'));
    return { status: response.status, retryAfterMs: retrySeconds > 0 ? retrySeconds * 1000 : 2000 };
  },
  beacon(batch) {
    const body = JSON.stringify(batch);
    if (
      !navigator.sendBeacon?.(
        '/v1/browser-diagnostics',
        new Blob([body], { type: 'application/json' }),
      )
    )
      void fetch('/v1/browser-diagnostics', {
        method: 'POST',
        credentials: 'same-origin',
        body,
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
      }).catch(() => {});
  },
  after: (ms, work) => browserScheduler.after(ms, work),
};

function restoreQueue(value: unknown): BrowserDiagnosticBatch[] {
  if (!Array.isArray(value)) return [];
  const batches: BrowserDiagnosticBatch[] = [];
  let remaining = 128;
  for (const entry of value as unknown[]) {
    if (!remaining) break;
    if (!entry || typeof entry !== 'object' || !('events' in entry) || !Array.isArray(entry.events))
      continue;
    const batch = entry as BrowserDiagnosticBatch;
    const events = batch.events.slice(0, Math.min(32, remaining));
    if (!events.length) continue;
    batches.push({ ...batch, events: events as BrowserDiagnosticBatch['events'] });
    remaining -= events.length;
  }
  return batches;
}

function completedStatus(status: number): boolean {
  return (status >= 200 && status < 300) || [400, 404, 409, 413].includes(status);
}

/** The call that observations belong to. An ended one may still report its last sound. */
interface Call {
  open: boolean;
  target?: Pick<BrowserDiagnosticBatch, 'sessionId' | 'clientGen'>;
  early: BrowserDiagnostic[];
}

/** Fixed vocabulary only. Never connect the local text/transcript log to this sink. */
export class BrowserDiagnostics {
  private call: Call = { open: false, early: [] };
  private readonly queue: BrowserDiagnosticBatch[];
  private readonly sealed = new WeakSet<BrowserDiagnosticBatch>();
  private sending: BrowserDiagnosticBatch | undefined;
  private cancel: (() => void) | undefined;
  private minute = -1;
  private count = 0;
  constructor(private readonly env: Environment = environment) {
    this.queue = [];
    try {
      this.queue.push(...restoreQueue(env.read()));
    } catch {
      // A damaged or unavailable tab store must never prevent call setup.
    }
    this.queue.forEach((batch) => this.sealed.add(batch));
    env.save(this.queue);
  }
  /** Returns the new call's own sink, which stays its own when a next call begins. */
  begin(): { record: (observation: BrowserObservation) => void; end: () => void } {
    const call: Call = { open: true, early: [] };
    this.call = call;
    return {
      record: (observation) => this.add(call, observation),
      end: () => this.close(call),
    };
  }
  bind(welcome: AudioWelcome): void {
    const call = this.call;
    if (!welcome.diagnosticSessionId) return;
    call.target = { sessionId: welcome.diagnosticSessionId, clientGen: welcome.clientGen };
    for (const event of call.early) this.enqueue(call.target, event);
    call.early = [];
    this.schedule();
  }
  record = (observation: BrowserObservation): void => this.add(this.call, observation);
  private add(call: Call, observation: BrowserObservation): void {
    if (!call.open) return;
    const minute = Math.floor(this.env.now() / 60_000);
    if (minute !== this.minute) [this.minute, this.count] = [minute, 0];
    if (this.count++ >= 120) return;
    const event = { ...observation, at: new Date(this.env.now()).toISOString() };
    if (call.target) this.enqueue(call.target, event);
    else if (call.early.length < 128) call.early.push(event);
  }
  private enqueue(target: NonNullable<Call['target']>, event: BrowserDiagnostic): void {
    if (this.queue.reduce((sum, batch) => sum + batch.events.length, 0) >= 128) return;
    const last = this.queue.at(-1);
    if (
      last &&
      !this.sealed.has(last) &&
      last.sessionId === target.sessionId &&
      last.clientGen === target.clientGen &&
      last.events.length < 32
    )
      last.events.push(event);
    else this.queue.push({ ...target, id: this.env.uuid(), events: [event] });
    this.env.save(this.queue);
    this.schedule();
  }
  end(): void {
    this.close(this.call);
  }
  private close(call: Call): void {
    call.open = false;
    void this.flush();
  }
  private schedule(ms = 250): void {
    if (this.cancel || !this.queue.length) return;
    this.cancel = this.env.after(ms, () => {
      this.cancel = undefined;
      void this.flush();
    });
  }
  async flush(unloading = false): Promise<void> {
    this.cancel?.();
    this.cancel = undefined;
    if (unloading) {
      // Keep these batches for retry on pageshow/reload. The server deduplicates batch IDs.
      for (const batch of this.queue) {
        this.sealed.add(batch);
        this.env.beacon(batch);
      }
      return;
    }
    if (this.sending || !this.env.online() || !this.queue.length) return;
    const batch = this.queue[0]!;
    this.sending = batch;
    this.sealed.add(batch);
    let drained = false;
    let rateLimited = false;
    let delay = 2000;
    try {
      const response = await this.env.send(batch);
      delay = response.retryAfterMs ?? delay;
      rateLimited = response.status === 429;
      if (completedStatus(response.status)) {
        drained = true;
        delay = 250;
        this.queue.shift();
        this.env.save(this.queue);
      }
    } catch {
      // Offline reports retain their original session and browser timestamp.
    } finally {
      this.sending = undefined;
      if (drained || rateLimited || this.call.open) this.schedule(delay);
    }
  }
}

export function watchDiagnosticPage(diagnostics: BrowserDiagnostics, view = globalThis): void {
  void diagnostics.flush();
  const page = (event: PageTransitionEvent) => {
    diagnostics.record({
      kind: event.type === 'pagehide' ? 'pagehide' : 'pageshow',
      persisted: event.persisted,
      online: view.navigator.onLine,
    });
    void diagnostics.flush(event.type === 'pagehide');
  };
  view.addEventListener?.('pagehide', page);
  view.addEventListener?.('pageshow', page);
  view.document?.addEventListener('visibilitychange', () => {
    diagnostics.record({
      kind: 'visibilitychange',
      visibility: view.document.visibilityState,
      online: view.navigator.onLine,
    });
    if (view.document.hidden) void diagnostics.flush(true);
  });
  for (const kind of ['online', 'offline'] as const)
    view.addEventListener?.(kind, () => {
      diagnostics.record({ kind, online: view.navigator.onLine });
      if (kind === 'online') void diagnostics.flush();
    });
}
