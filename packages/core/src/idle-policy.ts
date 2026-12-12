import type { IdleCapabilities, IdleConfig } from './contracts';
import { idleDefaults } from './config';

/** Decisions depend on declarations, never provider names or inferred standby billing. */
export class IdlePolicy {
  private readonly profile: typeof idleDefaults;
  constructor(
    private readonly capabilities: IdleCapabilities | undefined,
    profile: IdleConfig = {},
  ) {
    this.profile = { ...idleDefaults, ...profile };
  }
  decide(input: {
    quietSeconds: number;
    busy: boolean;
    away: boolean;
    standby: boolean;
    canStandby: boolean;
    canDetect: boolean;
  }): 'active' | 'standby' | 'closed' | 'timeout' {
    const c = this.capabilities;
    if (input.busy) return 'active';
    if (this.profile.policy === 'active') return this.active(input.quietSeconds);
    if (!c) return 'active';
    if (this.cheapActive()) return 'active';
    const threshold = input.away ? this.profile.awayAfterSeconds : this.profile.closeAfterSeconds;
    if (input.quietSeconds >= threshold && (input.away || input.canDetect) && this.canReopen())
      return 'closed';
    if (
      !input.standby &&
      input.canStandby &&
      c.standby === 'supported' &&
      this.canSleep(input.quietSeconds)
    )
      return 'standby';
    return 'active';
  }
  private active(seconds: number): 'timeout' | 'active' {
    const limit = this.profile.safetyCloseAfterSeconds;
    return limit > 0 && seconds >= limit ? 'timeout' : 'active';
  }
  private cheapActive(): boolean {
    const price = this.capabilities!.activeBilling.perMinute;
    return price !== null && price <= this.profile.activeMaxPerMinute;
  }
  private canReopen(): boolean {
    const c = this.capabilities;
    return c?.reopen === 'supported' && ['history', 'provider'].includes(c.restoration);
  }
  private canSleep(seconds: number): boolean {
    return (
      this.capabilities!.speechWake === 'supported' && seconds >= this.profile.standbyAfterSeconds
    );
  }
  message(standby: boolean): 'inject' | 'reopen' | 'queued' {
    const c = this.capabilities;
    if (!standby || c?.messageWake === 'supported') return 'inject';
    if (this.canReopen()) return 'reopen';
    return 'queued';
  }
}
