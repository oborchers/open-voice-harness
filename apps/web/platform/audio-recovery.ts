/**
 * The one place that asks whether a call on a phone can be heard and can hear. A disturbance gets
 * one automatic attempt. The person is asked for a tap only when the phone refuses, or when nothing
 * has worked for so long that waiting is no longer honest.
 */
import type { Scheduler } from '@ovh/core/contracts';
import type { AudioPaths } from '../client/ports';

/**
 * How long audio may neither run nor be refused before the call offers a tap. It is the patience
 * for a silent media connection (rtc-connection.ts), far above the 2.7 s that a phone needed at
 * most to switch the microphone on.
 */
const audioPatienceMs = 10_000;
/** After an attempt worked, the next one waits this long, so that they cannot chase each other. */
const attemptSpacingMs = 2000;

interface RecoveryPorts {
  /** Nothing to judge without a phone call. */
  read(): AudioPaths | undefined;
  hidden(): boolean;
  /** `newCapture` also asks for another microphone. */
  restart(newCapture: boolean): Promise<void> | undefined;
  changed(): void;
  scheduler: Scheduler;
}

export class AudioRecovery {
  /** The faults of this disturbance that had their attempt. */
  private readonly tried = new Set<string>();
  private waiters: (() => void)[] = [];
  private stuck = false;
  private silent = false;
  private shown = '';
  private disturbance = 0;
  private cancelPatience: (() => void) | undefined;
  private cancelSpacing: (() => void) | undefined;

  constructor(private readonly ports: RecoveryPorts) {}

  /** The phone refused, or nothing worked for too long. */
  get tapNeeded(): boolean {
    return this.stuck;
  }

  /** Audio is missing and may still return by itself. */
  get restoring(): boolean {
    return !this.stuck && this.silent;
  }

  check(): void {
    const paths = this.ports.read();
    if (!paths) return;
    if (paths.capture === 'running' && paths.playback && !paths.held) return this.recovered();
    this.cancelPatience ??= this.ports.scheduler.after(audioPatienceMs, () => this.giveUp());
    // A microphone that is only muted is the system's turn, the call itself can be heard.
    this.silent = !paths.playback || paths.capture === 'ended';
    this.attempt(paths);
    this.publish();
  }

  /** Resolves once the call can be heard and can hear. */
  running(): Promise<void> {
    return new Promise((resolve) => {
      if (!this.ports.read()) return resolve();
      this.waiters.push(resolve);
      this.check();
    });
  }

  /** The phone refused to switch the microphone on again. */
  refuse(): void {
    this.check();
    // A check that found everything running has ended the disturbance.
    if (!this.cancelPatience) return;
    this.stuck = true;
    this.publish();
  }

  /** The person's tap worked, so the audio is judged afresh. */
  tapped(): void {
    this.end();
    this.check();
  }

  /** The call is over. */
  reset(): void {
    this.end();
    this.waiters = [];
    this.shown = '';
  }

  private end(): void {
    this.disturbance++;
    this.cancelPatience?.();
    this.cancelSpacing?.();
    this.cancelPatience = this.cancelSpacing = undefined;
    this.tried.clear();
    this.stuck = this.silent = false;
  }

  private attempt(paths: AudioPaths): void {
    const hidden = this.ports.hidden();
    const fault = [paths.capture, paths.playback, paths.held, paths.connection, hidden].join(' ');
    if (this.cancelSpacing || this.tried.has(fault)) return;
    this.tried.add(fault);
    const own = this.disturbance;
    // Only a new microphone waits for a visible page, what exists resumes on a locked phone too.
    const restart = () =>
      own === this.disturbance
        ? this.ports.restart(paths.capture === 'ended' && !hidden)
        : undefined;
    // The attempt starts once whoever reported the fault is done with it.
    void Promise.resolve()
      .then(restart)
      .then(
        () => own === this.disturbance && this.check(),
        (error: unknown) => {
          if (own !== this.disturbance) return;
          // While the system holds the audio, a refusal says nothing about a tap.
          if (refusal(error) && !this.ports.read()?.held) this.stuck = true;
          this.check();
        },
      );
  }

  private recovered(): void {
    this.disturbance++;
    this.cancelPatience?.();
    this.cancelPatience = undefined;
    this.stuck = this.silent = false;
    if (this.tried.size) this.spaceAttempts();
    this.publish();
    this.waiters.splice(0).forEach((resolve) => resolve());
  }

  /** The next disturbance is a new one. Its attempt starts after a short pause. */
  private spaceAttempts(): void {
    this.tried.clear();
    this.cancelSpacing?.();
    this.cancelSpacing = this.ports.scheduler.after(attemptSpacingMs, () => {
      this.cancelSpacing = undefined;
      if (this.cancelPatience) this.check();
    });
  }

  private giveUp(): void {
    const paths = this.ports.read();
    if (!paths) return;
    if (paths.capture === 'running' && paths.playback && !paths.held) return this.recovered();
    this.stuck = true;
    this.publish();
  }

  private publish(): void {
    const next = `${this.tapNeeded} ${this.restoring}`;
    if (next === (this.shown || 'false false')) return;
    this.shown = next;
    this.ports.changed();
  }
}

function refusal(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'NotAllowedError';
}
