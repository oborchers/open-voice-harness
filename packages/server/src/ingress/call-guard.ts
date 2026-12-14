import { idleDefaults } from '@ovh/core';
import type { IdleConfig, Scheduler } from '@ovh/core/contracts';

type CallLimit = 'silence_timeout' | 'time_limit';

/** Call deadlines survive provider and browser reconnects. Only conversation evidence renews idle time. */
export class CallGuard {
  private readonly idleMs: number;
  private readonly maxMs: number;
  private readonly recentMs: number;
  private readonly warningMs: number;
  private startedAt: number | undefined;
  private lastActivity: number | undefined;
  private lastUserInput: number | undefined;
  private idleResetAt: number | undefined;
  private microphonePaused = false;
  private attentionHeld = false;
  private established = false;
  private warned = false;
  private cancelIdle: (() => void) | undefined;
  private cancelMax: (() => void) | undefined;

  constructor(
    settings: IdleConfig | undefined,
    private readonly clock: { now(): number; scheduler: Scheduler },
    private readonly actions: {
      busy(): boolean;
      warn(active: boolean): void;
      end(reason: CallLimit): void;
    },
  ) {
    const config = { ...idleDefaults, ...settings };
    this.idleMs = config.safetyCloseAfterSeconds * 1000;
    this.maxMs = config.maxCallSeconds * 1000;
    this.recentMs = config.reconnectActivitySeconds * 1000;
    this.warningMs = Math.min(30000, this.idleMs / 2);
  }

  start(): void {
    this.startedAt = this.clock.now();
    if (this.idleMs) this.scheduleIdle();
    if (this.maxMs)
      this.cancelMax = this.clock.scheduler.after(this.maxMs, () => this.actions.end('time_limit'));
  }

  activity(userInput = false): void {
    if (this.startedAt === undefined) return;
    this.lastActivity = this.clock.now();
    if (userInput) {
      this.lastUserInput = this.lastActivity;
      this.attentionHeld = false;
    }
    this.keepCall();
  }

  keepCall(): void {
    if (this.startedAt === undefined) return;
    this.idleResetAt = this.clock.now();
    if (!this.warned) return;
    this.warned = false;
    this.cancelIdle?.();
    this.scheduleIdle();
    this.actions.warn(false);
  }

  microphone(state: 'on' | 'off' | 'paused'): void {
    this.microphonePaused = state !== 'on';
  }

  holdAttention(): boolean {
    this.attentionHeld ||=
      this.idleMs > 0 &&
      this.startedAt !== undefined &&
      this.microphonePaused &&
      this.clock.now() - (this.lastUserInput ?? this.startedAt) >= this.idleMs;
    return this.attentionHeld;
  }

  providerReady(): void {
    this.established = true;
  }

  mayRecover(): boolean {
    return (
      !this.established ||
      this.recentMs === 0 ||
      (this.lastActivity !== undefined && this.clock.now() - this.lastActivity <= this.recentMs)
    );
  }

  private scheduleIdle(): void {
    const now = this.clock.now();
    if (this.actions.busy()) {
      this.idleResetAt = now;
      this.cancelIdle = this.clock.scheduler.after(1000, () => this.scheduleIdle());
      if (this.warned) {
        this.warned = false;
        this.actions.warn(false);
      }
      return;
    }
    const quiet = now - (this.idleResetAt ?? this.startedAt!);
    if (quiet >= this.idleMs) {
      this.actions.end('silence_timeout');
      return;
    }
    const beforeWarning = this.idleMs - this.warningMs - quiet;
    const delay = beforeWarning > 0 ? beforeWarning : this.idleMs - quiet;
    this.cancelIdle = this.clock.scheduler.after(delay, () => this.scheduleIdle());
    if (beforeWarning <= 0 && !this.warned) {
      this.warned = true;
      this.actions.warn(true);
    }
  }

  close(): void {
    this.cancelIdle?.();
    this.cancelMax?.();
    this.cancelIdle = this.cancelMax = undefined;
    this.startedAt = this.lastActivity = this.lastUserInput = this.idleResetAt = undefined;
    this.warned = this.established = this.microphonePaused = this.attentionHeld = false;
  }
}
