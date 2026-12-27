import { idleDefaults } from '@ovh/core';
import type { Store } from '@ovh/core';
import type {
  CallStatus,
  ClientLink,
  LiveAdapter,
  LiveEvent,
  RuntimeConfig,
  Scheduler,
  SessionId,
  VoiceStatus,
} from '@ovh/core/contracts';

type CallLimit = 'silence_timeout' | 'time_limit';
export type RecoveryKind = 'control' | 'loss' | 'handover';
const checkpointMs = 30_000;
const pausedWorkGraceMs = 30 * 60 * 1000;
export class CallOwnerMismatch extends Error {}
type DisplayedCall = Omit<NonNullable<CallStatus['call']>, 'conversationId' | 'title'>;
type CallIdentity = { id: string; durationMs: number; state: 'new' | 'continued' | 'recovered' };

/** Call deadlines survive provider and browser reconnects. Only conversation evidence renews idle time. */
export class CallGuard {
  private readonly idleMs: number;
  private readonly maxMs: number;
  private readonly recentMs: number;
  private readonly warningMs: number;
  private caller: string | undefined;
  private displayed:
    | {
        id: string;
        startedAt: number;
        device: DisplayedCall['device'];
        awayAt?: number;
      }
    | undefined;
  private startedAt: number | undefined;
  private lastActivity: number | undefined;
  private lastUserInput: number | undefined;
  private continuedAt: number | undefined;
  private idleResetAt: number | undefined;
  private microphonePaused = false;
  private attentionHeld = false;
  private established = false;
  private warned = false;
  private expiryWarned = false;
  private cancelCheckpoint: (() => void) | undefined;
  private cancelIdle: (() => void) | undefined;
  private cancelMax: (() => void) | undefined;

  constructor(
    private readonly options: {
      profile: RuntimeConfig['profile'];
      store: Store;
      sessionId: SessionId;
      scheduler: Scheduler;
      live: LiveAdapter;
      token: () => string;
      backgroundWork?: () => boolean;
    },
    private readonly actions: {
      signal(reason: string, message?: string): void;
      end(reason: CallLimit): void;
    },
  ) {
    const config = { ...idleDefaults, ...options.profile.idle };
    this.idleMs = config.safetyCloseAfterSeconds * 1000;
    this.maxMs = config.maxCallSeconds * 1000;
    this.recentMs = config.reconnectActivitySeconds * 1000;
    this.warningMs = Math.min(30000, this.idleMs / 2);
  }

  claim(link: ClientLink, resumed: boolean): void {
    const now = this.now();
    this.claimDisplay(link, resumed, now);
    if (this.startedAt !== undefined) return;
    this.startedAt = now;
    this.lastUserInput = this.startedAt;
    this.attentionHeld = false;
    if (this.idleMs) this.scheduleIdle();
    if (this.maxMs) this.scheduleMax();
  }

  private claimDisplay(link: ClientLink, resumed: boolean, now: number): void {
    const { store, sessionId } = this.options;
    this.caller = link.caller;
    const identity = this.callIdentity(resumed, now);
    this.displayed = {
      id: identity.id,
      startedAt: now - identity.durationMs,
      device: /\b(iPhone|iPad|Android)\b/.exec(
        link.userAgent ?? '',
      )?.[1] as DisplayedCall['device'],
    };
    store.recordEvent(sessionId, identity.state === 'continued' ? 'call.client' : 'call.started', {
      // Names the call for diagnosis. It grants nothing: ending it needs the owner's credential.
      callId: identity.id,
      userAgent: link.userAgent ?? null,
      ...(identity.state === 'recovered' ? { priorDurationMs: identity.durationMs } : {}),
    });
    this.cancelCheckpoint?.();
    this.checkpoint();
  }

  private callIdentity(resumed: boolean, now: number): CallIdentity {
    const { store, sessionId } = this.options;
    const calls = store.voice.calls;
    const previous = this.displayed;
    if (resumed && previous) {
      calls.resume(sessionId, previous.id, now);
      return { id: previous.id, durationMs: now - previous.startedAt, state: 'continued' };
    }
    const recovered = resumed ? calls.recover(sessionId, now) : undefined;
    if (recovered) return { ...recovered, state: 'recovered' };
    // A replacement without a valid resume token must not inherit the previous hangup action.
    if (previous) calls.finish(sessionId, previous.id, now);
    // A claim without a valid resume token has already started the call the store names.
    const id = (!resumed && store.voice.callId(sessionId)) || this.options.token();
    calls.start(sessionId, id, now);
    return { id, durationMs: 0, state: 'new' };
  }

  private checkpoint(): void {
    this.cancelCheckpoint = this.options.scheduler.after(checkpointMs, () => {
      const { store, sessionId } = this.options;
      if (!this.displayed) return;
      store.voice.calls.observe(sessionId, this.displayed.id, this.now());
      this.checkpoint();
    });
  }

  away(): void {
    const { store, sessionId } = this.options;
    if (this.displayed && this.displayed.awayAt === undefined) {
      this.displayed.awayAt = this.now();
      store.voice.calls.away(sessionId, this.displayed.id, this.displayed.awayAt);
    }
    this.cancelCheckpoint?.();
    this.cancelCheckpoint = undefined;
  }

  get id(): string | undefined {
    return this.displayed?.id;
  }

  ownedBy(owner: string): boolean {
    return this.caller === owner;
  }

  matches(owner: string | undefined, id: string): boolean {
    return this.caller === owner && this.displayed?.id === id;
  }

  describe(
    owner: string,
    state: VoiceStatus['state'],
    reloadRemaining?: (elapsedMs: number) => number | undefined,
  ): DisplayedCall | undefined {
    if (!this.displayed || !this.ownedBy(owner)) return;
    const { id, startedAt, device, awayAt } = this.displayed;
    const now = this.now();
    const reloadRemainingMs = awayAt === undefined ? undefined : reloadRemaining?.(now - awayAt);
    return {
      id,
      state: state === 'inactive' ? 'disconnected' : state,
      durationSeconds: Math.max(0, Math.floor(((awayAt ?? now) - startedAt) / 1000)),
      ...(reloadRemainingMs === undefined ? {} : { reloadRemainingMs }),
      ...(device ? { device } : {}),
    };
  }

  private now(): number {
    return this.options.store.voice.now();
  }

  hasWork(): boolean {
    return this.now() < this.workDeadline() && this.runningWork();
  }

  private runningWork(): boolean {
    const { live, store, sessionId, backgroundWork } = this.options;
    return (
      live.immediateWork === true ||
      store.toolCallQueries.hasLiveCalls(sessionId) ||
      store.hasWorkingTasks(sessionId) ||
      store.remoteMcp.hasRunning(sessionId) ||
      backgroundWork?.() === true
    );
  }

  private notice(reason: string, key: string): void {
    const { strings, language } = this.options.profile;
    this.actions.signal(reason, strings[`${key}_${language?.split('-')[0]}`] ?? strings[key]);
  }

  providerOpening(): void {
    this.expiryWarned = false;
  }

  observe(event: LiveEvent): void {
    if (event.type === 'transcript' && event.text.trim()) this.activity(event.role === 'user');
    if (event.type === 'userActivity' && event.observation === 'observed') this.activity(true);
    if (event.type === 'usage') this.warnExpiry(event.remainingSeconds);
  }

  private warnExpiry(remaining?: number): void {
    if (remaining === undefined || remaining > 30 || remaining <= 0 || this.expiryWarned) return;
    this.expiryWarned = true;
    this.notice('provider_expiring', 'call_provider_expiring');
  }

  activity(userInput = false): void {
    if (this.startedAt === undefined || (!userInput && this.holdAttention())) return;
    this.lastActivity = this.now();
    if (userInput) {
      this.lastUserInput = this.lastActivity;
      this.attentionHeld = false;
    }
    this.resetIdle();
  }

  keepCall(): void {
    if (this.startedAt === undefined) return;
    this.continuedAt = this.now();
    this.resetIdle();
  }

  private resetIdle(): void {
    this.idleResetAt = this.now();
    if (!this.warned) return;
    this.warned = false;
    this.cancelIdle?.();
    this.scheduleIdle();
    this.actions.signal('idle_warning_cleared');
  }

  microphone(state: 'on' | 'off' | 'paused'): void {
    if (state === 'on' && this.microphonePaused) this.holdAttention();
    this.microphonePaused = state !== 'on';
  }

  holdAttention(): boolean {
    this.attentionHeld ||=
      this.idleMs > 0 &&
      this.startedAt !== undefined &&
      this.microphonePaused &&
      this.now() - (this.lastUserInput ?? this.startedAt) >= this.idleMs;
    return this.attentionHeld;
  }

  providerReady(): void {
    this.established = true;
  }

  mayRecover(kind: RecoveryKind): boolean {
    const window = kind === 'handover' ? this.recentMs : this.idleMs;
    const activity = kind === 'control' ? (this.idleResetAt ?? this.startedAt) : this.lastActivity;
    return (
      !this.established ||
      window === 0 ||
      (activity !== undefined && this.now() - activity <= window) ||
      this.hasWork()
    );
  }

  private workDeadline(): number {
    if (!this.microphonePaused || !this.idleMs || this.lastUserInput === undefined) return Infinity;
    return Math.max(this.lastUserInput, this.continuedAt ?? 0) + this.idleMs + pausedWorkGraceMs;
  }

  private scheduleMax(): void {
    const remaining = this.startedAt! + this.maxMs - this.now();
    if (remaining <= 0) this.actions.end('time_limit');
    else this.cancelMax = this.options.scheduler.after(remaining, () => this.scheduleMax());
  }

  private scheduleIdle(): void {
    const now = this.now();
    const workDeadline = this.workDeadline();
    const working = this.runningWork();
    const untilWorkWarning = workDeadline - this.warningMs - now;
    if (working && untilWorkWarning > 0) {
      this.idleResetAt = now;
      this.cancelIdle = this.options.scheduler.after(Math.min(1000, untilWorkWarning), () =>
        this.scheduleIdle(),
      );
      if (this.warned) {
        this.warned = false;
        this.actions.signal('idle_warning_cleared');
      }
      return;
    }
    const idleDeadline = (this.idleResetAt ?? this.startedAt!) + this.idleMs;
    const remaining = (working ? workDeadline : Math.min(workDeadline, idleDeadline)) - now;
    if (remaining <= 0) {
      this.actions.end('silence_timeout');
      return;
    }
    const beforeWarning = remaining - this.warningMs;
    const delay = beforeWarning > 0 ? beforeWarning : remaining;
    this.cancelIdle = this.options.scheduler.after(delay, () => this.scheduleIdle());
    if (beforeWarning <= 0 && !this.warned) {
      this.warned = true;
      this.notice('idle_warning', 'call_idle_warning');
    }
  }

  close(confirmedEnd = false): void {
    const { store, sessionId } = this.options;
    if (this.displayed) {
      if (confirmedEnd) store.voice.endCall(sessionId);
      store.voice.calls.finish(sessionId, this.displayed.id, this.now());
    }
    this.cancelCheckpoint?.();
    this.cancelCheckpoint = undefined;
    this.cancelIdle?.();
    this.cancelMax?.();
    this.cancelIdle = this.cancelMax = undefined;
    this.caller = undefined;
    this.displayed = undefined;
    this.startedAt =
      this.lastActivity =
      this.lastUserInput =
      this.idleResetAt =
      this.continuedAt =
        undefined;
    this.warned = this.established = this.microphonePaused = false;
  }
}
