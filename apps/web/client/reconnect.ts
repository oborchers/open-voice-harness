import { retryDelay } from '@ovh/core/contracts';
import type {
  AudioControl,
  AudioSignal,
  AudioWelcome,
  ClientLink,
  PlaybackProgress,
} from '@ovh/core/contracts';
import type { ClientPorts, VoiceDevice } from './ports';

/** Socket generations suppress late close/data callbacks from replaced links. */
export class Reconnect {
  private link: ClientLink | undefined;
  private generation = 0;
  private attempts = 0;
  private cancel: (() => void) | undefined;
  private stopped = false;
  private helloSent = false;
  private helloAttempted = false;
  private online = true;
  private cancelProbe: (() => void) | undefined;
  private heardAt = -Infinity;
  private readonly stopWatching: (() => void) | undefined;
  constructor(
    private readonly network: Pick<
      ClientPorts,
      'connect' | 'scheduler' | 'networkEvents' | 'checkConnection'
    >,
    private readonly ports: {
      open: (current: () => boolean) => void;
      data: (value: string | Uint8Array) => void;
      lost: () => void;
    },
  ) {
    this.stopWatching = network.networkEvents?.((online, stale) => {
      if (this.stopped) return;
      if (online === this.online) {
        if (online && stale) this.check();
        return;
      }
      this.online = online;
      if (online) this.start();
      else this.lost();
    });
  }
  start(): void {
    if (this.stopped || !this.online) return;
    this.cancel?.();
    this.cancel = undefined;
    const generation = ++this.generation;
    const current = () => generation === this.generation;
    try {
      this.link = this.network.connect({
        open: () => {
          if (!current()) return;
          this.heard();
          this.ports.open(current);
        },
        data: (data) => {
          if (!current()) return;
          this.heard();
          this.ports.data(data);
        },
        closed: () => {
          if (current()) this.lost();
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
  hello(data: string): void {
    this.helloSent = this.send(data);
    this.helloAttempted ||= this.helloSent;
  }
  get attemptedHello(): boolean {
    return this.helloAttempted;
  }
  restart(): void {
    this.lost();
    this.start();
  }
  private now(): number {
    return this.network.scheduler.now?.() ?? Date.now();
  }
  /** Traffic proves the link, also while a check of it still runs. */
  private heard(): void {
    this.heardAt = this.now();
    this.clearProbe();
  }
  /** A link that was silent may be dead although its socket never closed, as after a screen lock. */
  private check(): void {
    if (!this.network.checkConnection || this.cancelProbe) return;
    if (this.now() - this.heardAt < 5000) return;
    const probe = this.network.scheduler.after(3000, () => finish(false));
    const finish = (healthy: boolean) => {
      // Traffic, a new link or a stop has already answered this check.
      if (this.cancelProbe !== probe) return;
      this.clearProbe();
      if (!healthy) this.restart();
    };
    this.cancelProbe = probe;
    void this.network.checkConnection().then(finish, () => finish(false));
  }
  private clearProbe(): void {
    this.cancelProbe?.();
    this.cancelProbe = undefined;
  }
  private lost(): void {
    if (this.stopped) return;
    this.clearProbe();
    this.heardAt = -Infinity;
    this.cancel?.();
    this.cancel = undefined;
    ++this.generation;
    this.link?.close();
    this.link = undefined;
    this.helloSent = false;
    this.ports.lost();
    if (!this.online) return;
    const delay = retryDelay(this.attempts++, this.network.scheduler);
    this.cancel = this.network.scheduler.after(delay, () => this.start());
  }
  connected(): void {
    this.attempts = 0;
  }
  /** Sends the finish of an ended call that still waits for its last position. */
  flushFinish: (() => void) | undefined;
  async finish(
    finalPosition: Promise<PlaybackProgress> | undefined,
    sendFinish: boolean,
    localPlayback?: Promise<void>,
  ): Promise<void> {
    const link = sendFinish && this.helloSent ? this.link : undefined;
    this.stopReconnecting();
    let sent = false;
    const send = (this.flushFinish = () => {
      if (!sent) link?.send(JSON.stringify({ type: 'finish' }));
      sent = true;
    });
    if (link && finalPosition) {
      const progress = await this.boundedPosition(finalPosition);
      if (!sent && progress?.evidence?.rtcSamples)
        link.send(JSON.stringify({ type: 'receipt', progress }));
    }
    send();
    await localPlayback;
    this.close();
  }
  private boundedPosition(
    position: Promise<PlaybackProgress>,
  ): Promise<PlaybackProgress | undefined> {
    return new Promise((resolve) => {
      const cancel = this.network.scheduler.after(100, () => resolve(undefined));
      const finish = (progress?: PlaybackProgress) => {
        cancel();
        resolve(progress);
      };
      void position.then(finish, () => finish());
    });
  }
  private stopReconnecting(): void {
    this.stopped = true;
    this.clearProbe();
    this.stopWatching?.();
    this.generation++;
    this.cancel?.();
    this.cancel = undefined;
  }
  close(): void {
    this.stopReconnecting();
    this.link?.close();
    this.link = undefined;
  }
}

export function callHello(
  rtc: boolean,
  reconnecting: boolean,
  resumeToken: string | undefined,
  played: PlaybackProgress | undefined,
): string {
  const control: AudioControl = {
    type: 'hello',
    version: 1,
    capabilities: [
      ...(rtc ? (['rtc'] as const) : ([] as const)),
      ...(reconnecting ? (['resume-only'] as const) : ([] as const)),
    ],
    ...(resumeToken ? { resumeToken } : {}),
    ...(!reconnecting ? { newStart: true } : {}),
    ...(played?.samplePosition !== undefined
      ? { lastPlayed: { segment: played.segment, samplePosition: played.samplePosition } }
      : {}),
  };
  return JSON.stringify(control);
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
      'resume_unavailable',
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
  // Only shown: nothing about it needs to be heard.
  else if (event.reason === 'voice_replaced') ports.status(event.reason, event.message);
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
