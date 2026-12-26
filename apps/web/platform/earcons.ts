import { audioClock, steadyAudio, type TimedScheduler } from './audio-clock';
import type { BrowserObservation } from './browser-diagnostics';
import { browserScheduler } from './network';

/** 12 dB below the asset, for a phone whose call mode distorts louder sounds. */
const quietGain = 0.25;

export type AudioAsset = (path: string) => Promise<ArrayBuffer>;

export class Earcons {
  private readonly buffers = new Map<string, AudioBuffer>();
  private enabled = false;
  private loopSource: { source: AudioBufferSourceNode; gain: GainNode } | undefined;
  private configuration = 0;
  /** A sound that waits for the audio clock gives way to any sound that was requested later. */
  private requested = 0;
  private released = false;
  constructor(
    private readonly context: AudioContext,
    private readonly asset: AudioAsset,
    private readonly scheduler: TimedScheduler = browserScheduler,
    private readonly diagnostic?: (event: BrowserObservation) => void,
    private readonly audioSession = (
      globalThis.navigator as (Navigator & { audioSession?: { type: string } }) | undefined
    )?.audioSession,
  ) {}
  async configure(enabled: boolean, paths: { [key: string]: string }): Promise<void> {
    this.stopLoop();
    const generation = ++this.configuration;
    this.enabled = enabled;
    this.buffers.clear();
    // The working tone can be switched on during a call, so it is loaded either way.
    // The server signals work only while the setting allows the tone.
    if (!enabled) return this.load('working', paths['working'] ?? '', generation);
    await this.load('dialing', paths['dialing'] ?? '', generation);
    for (const [name, path] of Object.entries(paths))
      if (name !== 'dialing') void this.load(name, path, generation);
  }
  private async load(name: string, path: string, generation: number): Promise<void> {
    if (!path) return;
    try {
      const buffer = await this.context.decodeAudioData(await this.asset(path));
      if (generation === this.configuration) {
        this.buffers.set(name, buffer);
        this.report(name, 'loaded');
      }
    } catch {
      if (generation === this.configuration) this.report(name, 'load_failed');
      // Optional sound loading must not delay or fail the call.
    }
  }
  /** The device closed. A sound that still waits leaves the audio session to the next call. */
  release(): void {
    this.released = true;
  }
  /** With `wanted` the loop waits like `play` and plays quietly. */
  loop(name: string, wanted?: () => boolean): void {
    const request = ++this.requested;
    this.stopLoop();
    if (wanted && this.enabled && this.buffers.has(name))
      void steadyAudio(this.context, this.scheduler).then(() => {
        if (request === this.requested && wanted()) this.startLoop(name, quietGain);
      });
    else this.startLoop(name);
  }
  private startLoop(name: string, level = 1): void {
    const buffer = this.buffers.get(name);
    if (this.skip(name, buffer) || !buffer) return;
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const gain = this.context.createGain();
    gain.gain.value = level;
    source.connect(gain);
    gain.connect(this.context.destination);
    source.start();
    this.report(name, 'started');
    this.loopSource = { source, gain };
  }
  /** A single short sound without diagnostics, because work repeats it. */
  pulse(name: string): (() => void) | undefined {
    const buffer = this.buffers.get(name);
    if (!buffer || this.context.state !== 'running') return;
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    const gain = this.context.createGain();
    source.connect(gain);
    gain.connect(this.context.destination);
    let done = false;
    const release = () => {
      done = true;
      source.disconnect();
      gain.disconnect();
    };
    source.onended = release;
    source.start();
    return () => {
      if (!done) this.fade(source, gain);
      done = true;
    };
  }
  stopLoop(): void {
    const playing = this.loopSource;
    this.loopSource = undefined;
    if (playing) this.fade(playing.source, playing.gain);
  }
  private fade(source: AudioBufferSourceNode, gain: GainNode): void {
    const now = this.context.currentTime;
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(0, now + 0.025);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
    };
    source.stop(now + 0.025);
  }
  /**
   * With `wanted` the sound waits for a steady audio clock and plays quietly, if still wanted.
   * With `settle` the hangup sound waits for that clock too, after the microphone was released.
   */
  play(
    name: string,
    started?: () => void,
    wanted?: () => boolean,
    settle?: boolean,
  ): Promise<void> {
    const request = ++this.requested;
    if (wanted && this.enabled && this.buffers.has(name))
      return steadyAudio(this.context, this.scheduler).then(() =>
        request === this.requested && wanted()
          ? this.playLoaded(name, started, quietGain)
          : undefined,
      );
    if (name !== 'ended') return this.playLoaded(name, started);
    const previousType = this.audioSession?.type;
    this.setAudioType('playback');
    const prepared = settle ? this.settleHangup() : this.prepareHangup();
    const playing = prepared
      ? prepared.then(() => this.playLoaded(name, started))
      : this.playLoaded(name, started);
    return playing.finally(() => {
      if (!this.released) this.setAudioType(previousType);
    });
  }
  /** Releasing the microphone reroutes a phone's output, which may stall or pause the context. */
  private async settleHangup(): Promise<void> {
    await this.prepareHangup();
    await steadyAudio(this.context, this.scheduler);
    await this.prepareHangup();
  }
  private setAudioType(type: string | undefined): void {
    try {
      if (this.audioSession && type !== undefined) this.audioSession.type = type;
    } catch {
      // Optional audio routing must not prevent the sound or resource cleanup.
    }
  }
  private prepareHangup(): Promise<void> | undefined {
    if (this.context.state === 'running') return;
    return new Promise<void>((resolve) => {
      const cancel = this.scheduler.after(500, resolve);
      void this.context
        .resume()
        .catch(() => {})
        .finally(() => {
          cancel();
          resolve();
        });
    });
  }
  private playLoaded(name: string, started?: () => void, level = 1): Promise<void> {
    const buffer = this.buffers.get(name);
    if (this.skip(name, buffer) || !buffer) return Promise.resolve();
    return new Promise((resolve) => {
      const source = this.context.createBufferSource();
      source.buffer = buffer;
      source.connect(level === 1 ? this.context.destination : this.quieter(level));
      let finished = false;
      const lost = audioClock(this.context, this.scheduler);
      const finish = (timedOut: boolean) => {
        if (finished) return;
        finished = true;
        cancel();
        source.onended = null;
        if (timedOut) {
          try {
            source.stop();
          } catch {
            // An interrupted context may already have stopped its source.
          }
        }
        source.disconnect();
        const lostMs = Math.max(0, Math.round(lost()));
        this.report(name, timedOut ? 'timed_out' : 'ended', { lostMs });
        resolve();
      };
      const cancel = this.scheduler.after(Math.ceil(buffer.duration * 1000) + 500, () =>
        finish(true),
      );
      source.onended = () => finish(false);
      source.start();
      this.report(name, 'started');
      started?.();
    });
  }
  private quieter(level: number): AudioNode {
    const gain = this.context.createGain();
    gain.gain.value = level;
    gain.connect(this.context.destination);
    return gain;
  }
  private skip(name: string, buffer: AudioBuffer | undefined): boolean {
    const reason = !this.enabled
      ? 'disabled'
      : !buffer
        ? 'buffer_missing'
        : this.context.state !== 'running'
          ? 'context_not_running'
          : undefined;
    if (reason) this.report(name, 'skipped', { reason });
    return reason !== undefined;
  }
  private report(
    name: string,
    outcome: NonNullable<BrowserObservation['outcome']>,
    detail?: Pick<BrowserObservation, 'reason' | 'lostMs'>,
  ): void {
    if (
      !['dialing', 'ready', 'ended', 'lost', 'restored', 'standby', 'wake', 'working'].includes(
        name,
      )
    )
      return;
    this.diagnostic?.({
      kind: 'earcon',
      name: name as NonNullable<BrowserObservation['name']>,
      outcome,
      audioState: this.context.state,
      ...detail,
    });
  }
}
