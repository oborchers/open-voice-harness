import type { CallStartMark } from '@ovh/core/contracts';
import type { StartupDetail, VoiceDevice } from './ports';

/** Queue early observations until the server identifies the call generation. */
export class CallStartup {
  private clickedAt: number | undefined;
  private readonly pending: CallStartMark[] = [];
  private readonly phases = new Set<CallStartMark['phase']>();
  private enabled = false;
  constructor(
    private readonly clock: (() => number) | undefined,
    private readonly send: (mark: CallStartMark) => void,
  ) {}

  start(): void {
    this.clickedAt = this.clock?.();
    this.pending.length = 0;
    this.enabled = false;
    this.newProvider();
    this.mark('click');
  }
  newProvider(): void {
    this.phases.clear();
  }
  socketOpened(): void {
    // The replacement socket cannot send controls until its hello is accepted.
    this.enabled = false;
    this.mark('socket_open');
  }
  mark(phase: CallStartMark['phase'], detail?: StartupDetail): void {
    const atMs = this.clock?.();
    if (atMs === undefined || this.clickedAt === undefined || this.phases.has(phase)) return;
    this.phases.add(phase);
    const mark = { phase, atMs, sinceClickMs: atMs - this.clickedAt, ...detail };
    if (this.enabled) this.send(mark);
    else this.pending.push(mark);
  }
  welcome(enabled: boolean): void {
    this.enabled = false;
    this.mark('welcome');
    this.enabled = enabled;
    for (const mark of this.pending.splice(0)) if (enabled) this.send(mark);
  }
  async playReady(
    device: VoiceDevice,
    tone: 'ready' | 'restored',
    current: () => boolean,
  ): Promise<void> {
    if (tone === 'restored') return device.play(tone);
    let started = false;
    await device.play(tone, () => {
      started = true;
      if (current()) this.mark('ready_tone_started');
    });
    if (!started && current()) this.mark('ready_tone_skipped');
  }
}
