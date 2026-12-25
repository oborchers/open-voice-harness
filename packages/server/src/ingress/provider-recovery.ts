import type { Store } from '@ovh/core';
import { retryDelay } from '@ovh/core/contracts';
import type { Scheduler, SessionId } from '@ovh/core/contracts';
import { atProviderExpiry, type ProviderFailure } from './relay-output';
import type { RecoveryKind } from './call-guard';

/** Lost media needs no recent speech to be replaced, only a call within its idle window. */
function recoveryKind(failure: ProviderFailure): RecoveryKind {
  if (failure === 'go_away') return 'handover';
  return failure === 'browser_lost' ? 'control' : 'loss';
}

export class ProviderRecovery {
  private attempts = 0;
  private cancelRetry: (() => void) | undefined;
  private cancelStable: (() => void) | undefined;
  private cancelExpiry: (() => void) | undefined;

  constructor(
    private readonly options: { store: Store; sessionId: SessionId; scheduler: Scheduler },
    private readonly actions: {
      mayRecover(kind: RecoveryKind): boolean;
      declined(path: string, failure: string): void;
      diagnose(error: string, path: string, attempt: number): void;
      prepare(): boolean;
      open(): void;
      expired(): void;
      hasWork(): boolean;
      endExpired(path: string): void;
      terminal(
        reason: 'provider_unavailable' | 'provider_ended' | 'instructions_too_long',
        path: string,
        details?: string,
      ): void;
    },
  ) {}

  reset(): void {
    this.attempts = 0;
  }

  failure(failure: ProviderFailure, path: string, details?: string): void {
    if (failure === 'provider_expired') {
      if (this.actions.hasWork()) this.retry(failure, path);
      else this.actions.endExpired(path);
    } else if (
      failure === 'rejected' ||
      failure === 'ended' ||
      failure === 'instructions_too_long'
    ) {
      this.actions.terminal(
        failure === 'rejected'
          ? 'provider_unavailable'
          : failure === 'ended'
            ? 'provider_ended'
            : 'instructions_too_long',
        path,
        details,
      );
    } else if (failure !== 'command') {
      this.retry(failure, path, recoveryKind(failure));
    }
  }

  allow(path: string, failure: string, kind: RecoveryKind = 'loss'): boolean {
    if (this.actions.mayRecover(kind)) return true;
    this.actions.declined(path, failure);
    return false;
  }

  allowTransportRenewal(reason: string): boolean {
    return this.allow('live.transportRenewed', reason, reason === 'go_away' ? 'handover' : 'loss');
  }

  retry(error: string, path: string, kind?: RecoveryKind): void {
    if (!this.allow(path, error, kind)) return;
    this.actions.diagnose(error, path, this.attempts + 1);
    if (!this.actions.prepare()) return;
    this.delay(retryDelay(this.attempts++, this.options.scheduler), () => this.actions.open());
  }

  delay(milliseconds: number, work: () => void): void {
    this.cancelRetry = this.options.scheduler.after(milliseconds, work);
  }

  ready(expiresAt?: number): void {
    const { scheduler, store, sessionId } = this.options;
    this.unstable();
    this.cancelStable = scheduler.after(60000, () => {
      store.voice.stableProvider(sessionId);
      this.reset();
    });
    this.cancelExpiry?.();
    this.cancelExpiry = undefined;
    if (expiresAt === undefined) return;
    const deadline = expiresAt * 1000;
    this.cancelExpiry = atProviderExpiry(
      scheduler,
      () => store.voice.now(),
      Math.max(store.voice.now(), deadline - 1000),
      () => {
        if (deadline <= store.voice.now()) this.actions.expired();
        else if (this.allow('provider.expiry', 'provider_expired', 'handover')) this.actions.open();
      },
    );
  }

  unstable(): void {
    this.cancelStable?.();
    this.cancelStable = undefined;
  }

  close(): void {
    this.unstable();
    this.cancelExpiry?.();
    this.cancelRetry?.();
    this.cancelExpiry = this.cancelRetry = undefined;
  }
}
