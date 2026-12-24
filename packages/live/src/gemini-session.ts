import { diagnosticMessage } from '@ovh/core/contracts';
import { providerDiagnostic, type ProviderDiagnostic } from './provider-diagnostic';
import { LiveConnectionRejected } from '@ovh/core/contracts';
import type {
  LiveConnect,
  LiveEvent,
  LiveSocket,
  LiveSocketFactory,
  LiveTool,
  LiveToolUpdate,
  Scheduler,
} from '@ovh/core/contracts';
import type { GeminiToolUpdate } from './generated/provider-contracts';
import { geminiSetup } from './gemini-setup';
import { geminiDeclarations } from './gemini-tools';
import { isGeminiModel } from './gemini-models';
import { object, text } from './protocol';

type Renewal = Extract<LiveEvent, { type: 'transportRenewed' }>;
type TransportCause = Pick<Renewal, 'reason' | 'closeCode'>;

// Provider protocol and the local handover deadline are documented in docs/runtime-contract.md.
const HANDLE_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const GO_AWAY_MARGIN_MS = 2000;
const RESUME_SETUP_TIMEOUT_MS = 5000;

interface SessionHooks {
  receive(data: string): void;
  diagnostic?(detail: ProviderDiagnostic): void;
  canResume(): boolean;
  renewed(event: Renewal): void;
  ended(reason: string, closeCode?: number): void;
}

/** One logical Gemini session can move between several WebSockets. */
export class GeminiSession {
  private socket: LiveSocket | undefined;
  private token = 0;
  private input: LiveConnect | undefined;
  private phase: 'opening' | 'ready' | 'renewing' | 'closed' = 'closed';
  private handle = '';
  private cancelHandle: (() => void) | undefined;
  private cancelDeadline: (() => void) | undefined;
  private leaving = false;
  private renewal: TransportCause | undefined;
  private droppedInputMs = 0;

  constructor(
    private readonly factory: LiveSocketFactory,
    private readonly scheduler: Scheduler,
    private readonly hooks: SessionHooks,
  ) {}

  get ready(): boolean {
    return this.phase === 'ready';
  }

  get renewing(): boolean {
    return this.phase === 'renewing';
  }

  connect(input: LiveConnect): void {
    this.input = input;
    this.phase = 'opening';
    this.open(input);
  }
  updateTools(tools: LiveTool[]): LiveToolUpdate {
    if (!this.ready || !isGeminiModel(this.input?.model)) return 'next-call';
    const declarations = geminiDeclarations(tools, this.input!.model);
    const frame: GeminiToolUpdate = {
      contextUpdate: {
        tools: { tools: declarations.length ? [{ functionDeclarations: declarations }] : [] },
      },
    };
    if (!this.send(frame)) return 'next-call';
    this.input = { ...this.input!, tools };
    return 'sent';
  }

  private open(input: LiveConnect, handle?: string): void {
    const token = ++this.token;
    try {
      this.socket = this.factory.open({
        open: () => {
          if (token === this.token && !this.send(geminiSetup(input, handle))) this.setupFailed();
        },
        message: (data) => {
          if (token === this.token) this.hooks.receive(data);
        },
        closed: (code) => {
          if (token === this.token)
            this.disconnected({
              reason: 'transport_closed',
              ...(code === undefined ? {} : { closeCode: code }),
            });
        },
        error: (failure, detail) => {
          if (token !== this.token) return;
          if (detail) this.hooks.diagnostic?.(providerDiagnostic({ type: 'websocket', ...detail }));
          if (failure === 'rejected') this.close('provider_rejected', 'setup_failed');
          else this.disconnected({ reason: 'transport_error' });
        },
      });
    } catch (error) {
      this.hooks.diagnostic?.(
        providerDiagnostic({ type: 'websocket', message: diagnosticMessage(error) }),
      );
      if (error instanceof LiveConnectionRejected) this.close('provider_rejected', 'setup_failed');
      else this.setupFailed();
    }
  }

  send(frame: object): boolean {
    try {
      return this.socket?.send(JSON.stringify(frame)) === true;
    } catch {
      return false;
    }
  }

  update(value: unknown): void {
    this.invalidateHandle();
    const update = object(value);
    this.handle = update['resumable'] === true ? text(update['newHandle']) : '';
    if (!this.handle.trim()) {
      this.handle = '';
      return;
    }
    this.cancelHandle = this.scheduler.after(HANDLE_MAX_AGE_MS, () => this.invalidateHandle());
  }

  invalidateHandle(): void {
    this.cancelHandle?.();
    this.cancelHandle = undefined;
    this.handle = '';
  }

  goAway(value: unknown): void {
    if (!this.ready || this.leaving) return;
    const timeLeft = /^([0-9]+(?:\.[0-9]+)?)s$/.exec(text(object(value)['timeLeft']));
    const delay = timeLeft ? Number(timeLeft[1]) * 1000 - GO_AWAY_MARGIN_MS : 0;
    this.leaving = true;
    this.boundary();
    if (!this.leaving) return;
    if (Number.isFinite(delay) && delay > 0) {
      this.cancelDeadline = this.scheduler.after(delay, () => this.leave());
    } else this.leave();
  }

  boundary(): void {
    if (this.leaving && this.handle && this.hooks.canResume()) this.leave();
  }

  private leave(): void {
    this.disconnected({ reason: 'go_away' });
  }

  private disconnected(cause: TransportCause): void {
    if (this.renewing) {
      this.fail('setup_failed', cause.closeCode);
      return;
    }
    if (!this.ready) {
      this.close(cause.reason, 'closed', cause.closeCode);
      return;
    }
    this.cancelWait();
    this.renewal = cause;
    if (!this.handle || !this.hooks.canResume()) {
      this.fail('unsafe_boundary');
      return;
    }
    const input = this.input!;
    const handle = this.handle;
    this.invalidateHandle();
    this.phase = 'renewing';
    this.detachSocket();
    this.notify('started');
    if (!this.renewing) return;
    this.cancelDeadline = this.scheduler.after(RESUME_SETUP_TIMEOUT_MS, () =>
      this.fail('setup_timeout'),
    );
    this.open(input, handle);
  }

  dropInput(milliseconds: number): void {
    this.droppedInputMs += milliseconds;
  }

  setupComplete(): void {
    this.cancelWait();
    this.phase = 'ready';
    this.notify('completed');
    this.renewal = undefined;
    this.droppedInputMs = 0;
  }

  setupFailed(): void {
    if (this.renewing) this.fail('setup_failed');
    else this.close('transport_error');
  }

  private fail(failure: NonNullable<Renewal['failure']>, closeCode?: number): void {
    const cause = this.renewal!;
    this.close(cause.reason, failure, closeCode ?? cause.closeCode);
  }

  private notify(phase: Renewal['phase'], failure?: Renewal['failure'], closeCode?: number): void {
    if (!this.renewal) return;
    this.hooks.renewed({
      type: 'transportRenewed',
      providerGen: this.input!.providerGen,
      ...this.renewal,
      phase,
      droppedInputMs: this.droppedInputMs,
      ...(failure ? { failure } : {}),
      ...(closeCode === undefined ? {} : { closeCode }),
    });
  }

  private cancelWait(): void {
    this.cancelDeadline?.();
    this.cancelDeadline = undefined;
    this.leaving = false;
  }

  private detachSocket(): void {
    ++this.token;
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
  }

  close(reason: string, failure: Renewal['failure'] = 'closed', closeCode?: number): void {
    if (this.phase === 'closed') return;
    this.phase = 'closed';
    this.cancelWait();
    this.invalidateHandle();
    this.detachSocket();
    this.notify('failed', failure, closeCode);
    this.renewal = undefined;
    this.droppedInputMs = 0;
    this.input = undefined;
    this.hooks.ended(reason, closeCode);
  }
}
