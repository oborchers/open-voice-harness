import { retryDelay } from '@ovh/core/contracts';
import type {
  AudioSignal,
  AudioWelcome,
  ClientLink,
  PlaybackProgress,
  Scheduler,
} from '@ovh/core/contracts';
import type { ClientPorts, VoiceDevice } from './ports';

/** Socket generations suppress late close/data callbacks from replaced links. */
export class Reconnect {
  private link: ClientLink | undefined;
  private generation = 0;
  private attempts = 0;
  private cancel: (() => void) | undefined;
  private stopped = false;
  constructor(
    private readonly ports: {
      connect: ClientPorts['connect'];
      scheduler: Scheduler;
      open: () => void;
      data: (value: string | Uint8Array) => void;
      lost: () => void;
    },
  ) {}
  start(): void {
    if (this.stopped) return;
    const generation = ++this.generation;
    try {
      this.link = this.ports.connect({
        open: () => {
          if (generation === this.generation) this.ports.open();
        },
        data: (data) => {
          if (generation === this.generation) this.ports.data(data);
        },
        closed: () => {
          if (generation === this.generation) this.lost();
        },
      });
    } catch {
      this.lost();
    }
  }
  send(data: string | Uint8Array): boolean {
    if (!this.link) return false;
    if (this.link.send(data)) return true;
    this.lost();
    return false;
  }
  private lost(): void {
    if (this.stopped) return;
    ++this.generation;
    this.link?.close();
    this.link = undefined;
    this.ports.lost();
    const delay = retryDelay(this.attempts++, this.ports.scheduler);
    this.cancel = this.ports.scheduler.after(delay, () => this.start());
  }
  connected(): void {
    this.attempts = 0;
  }
  async finish(finalPosition: Promise<PlaybackProgress> | undefined): Promise<void> {
    if (finalPosition) {
      const progress = await this.boundedPosition(finalPosition);
      if (progress?.evidence?.rtcSamples) this.send(JSON.stringify({ type: 'receipt', progress }));
    }
    this.send(JSON.stringify({ type: 'finish' }));
    this.close();
  }
  private boundedPosition(
    position: Promise<PlaybackProgress>,
  ): Promise<PlaybackProgress | undefined> {
    return new Promise((resolve) => {
      const cancel = this.ports.scheduler.after(100, () => resolve(undefined));
      const finish = (progress?: PlaybackProgress) => {
        cancel();
        resolve(progress);
      };
      void position.then(finish, () => finish());
    });
  }
  close(): void {
    this.stopped = true;
    this.generation++;
    this.cancel?.();
    this.cancel = undefined;
    this.link?.close();
    this.link = undefined;
  }
}

export function terminalBeforeWelcome(reason: string, welcome: AudioWelcome | undefined): boolean {
  return (
    [
      'client_outdated',
      'provider_unavailable',
      'instructions_too_long',
      'invalid_audio_control',
      'taken_over',
      'provider_ended',
      'provider_expired',
      'call_ended',
      'silence_timeout',
      'time_limit',
    ].includes(reason) ||
    (!welcome && ['cost_limit', 'limit', 'provider_limit', 'wake_limit'].includes(reason))
  );
}

export function callWarning(
  event: AudioSignal,
  device: VoiceDevice | undefined,
  ports: Pick<ClientPorts, 'status'>,
): boolean {
  if (event.reason === 'idle_warning_cleared') ports.status(event.reason);
  else if (event.reason === 'idle_warning' || event.reason === 'provider_expiring') {
    ports.status(event.reason, event.message);
    if (event.message) void device?.say?.(event.message).catch(() => {});
  } else return false;
  return true;
}

export async function endTone(
  device: VoiceDevice | undefined,
  reason: string,
  everReady: boolean,
): Promise<void> {
  const tone = endingSound(reason, everReady);
  if (tone) await device?.play(tone).catch(() => {});
}

function endingSound(reason: string, everReady: boolean): string | undefined {
  if (reason === 'silence_timeout') return 'standby';
  if (reason === 'ended' || reason === 'call_ended') return 'ended';
  const quiet = ['taken_over', 'limit', 'time_limit', 'cost_limit', 'provider_limit', 'wake_limit'];
  if (everReady && !quiet.includes(reason)) return 'lost';
}
