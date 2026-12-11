import type { PlayerConfig } from '@ovh/core/contracts';

type Config = NonNullable<PlayerConfig['ducking']>;

/** Output-only gain envelope. It never clears playback or changes speech confirmation. */
export class Ducking {
  private speaking = false;
  private allowed = true;
  private started = -Infinity;
  private ended = -Infinity;
  private from = 1;
  private attenuation = 1;
  private nextAttenuation = 1;
  private readonly config: Required<Config>;
  constructor(config: Config = {}) {
    this.config = {
      enabled: true,
      devices: 'same_group',
      level: 0.25,
      attackMs: 40,
      minMs: 750,
      tailMs: 300,
      releaseMs: 1000,
      releaseSteps: 20,
      erleDbForConfiguredDuckingDepth: 8,
      ...config,
    };
  }
  allow(allowed: boolean): void {
    if (!allowed) this.reset();
    this.allowed = allowed;
  }
  erle(db: number | undefined): void {
    const reference = this.config.erleDbForConfiguredDuckingDepth;
    this.nextAttenuation =
      db === undefined ? 1 : 10 ** ((Math.max(0, Math.min(reference, db)) - reference) / 20);
  }
  speech(speaking: boolean, now: number): void {
    if (speaking === this.speaking) return;
    if (speaking) {
      this.from = this.gain(now);
      // Adopt new stats only at an attack, preserving continuity during hold and release.
      this.attenuation = this.nextAttenuation;
      this.started = now;
    } else this.ended = now;
    this.speaking = speaking;
  }
  gain(now: number): number {
    if (!this.allowed || !this.config.enabled || this.started === -Infinity) return 1;
    const level = this.config.level * this.attenuation;
    const attack = Math.min(1, Math.max(0, (now - this.started) / this.config.attackMs));
    const lowered = this.from + (level - this.from) * attack;
    if (this.speaking) return lowered;
    const releaseAt = Math.max(this.started + this.config.minMs, this.ended + this.config.tailMs);
    const steps = this.config.releaseSteps;
    const release =
      Math.max(
        0,
        Math.min(steps, Math.floor(((now - releaseAt) / this.config.releaseMs) * steps)),
      ) / steps;
    return lowered + (1 - lowered) * release;
  }
  reset(): void {
    this.speaking = false;
    this.started = this.ended = -Infinity;
    this.from = this.attenuation = this.nextAttenuation = 1;
  }
}
