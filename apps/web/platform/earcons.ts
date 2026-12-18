import type { Scheduler } from '@ovh/core/contracts';
import { browserScheduler } from './network';

export type AudioAsset = (path: string) => Promise<ArrayBuffer>;

export class Earcons {
  private readonly buffers = new Map<string, AudioBuffer>();
  private enabled = false;
  private loopSource: { source: AudioBufferSourceNode; gain: GainNode } | undefined;
  private configuration = 0;
  constructor(
    private readonly context: AudioContext,
    private readonly asset: AudioAsset,
    private readonly scheduler: Scheduler = browserScheduler,
  ) {}
  async configure(enabled: boolean, paths: { [key: string]: string }): Promise<void> {
    this.stopLoop();
    const generation = ++this.configuration;
    this.enabled = enabled;
    this.buffers.clear();
    if (!enabled) return;
    await this.load('dialing', paths['dialing'] ?? '', generation);
    for (const [name, path] of Object.entries(paths))
      if (name !== 'dialing') void this.load(name, path, generation);
  }
  private async load(name: string, path: string, generation: number): Promise<void> {
    if (!path) return;
    try {
      const buffer = await this.context.decodeAudioData(await this.asset(path));
      if (generation === this.configuration) this.buffers.set(name, buffer);
    } catch {
      // Optional sound loading must not delay or fail the call.
    }
  }
  loop(name: string): void {
    this.stopLoop();
    const buffer = this.buffers.get(name);
    if (!this.enabled || !buffer || this.context.state !== 'running') return;
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const gain = this.context.createGain();
    source.connect(gain);
    gain.connect(this.context.destination);
    source.start();
    this.loopSource = { source, gain };
  }
  stopLoop(): void {
    const playing = this.loopSource;
    this.loopSource = undefined;
    if (!playing) return;
    const { source, gain } = playing;
    const now = this.context.currentTime;
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(0, now + 0.025);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
    };
    source.stop(now + 0.025);
  }
  play(name: string, started?: () => void): Promise<void> {
    const buffer = this.buffers.get(name);
    if (!this.enabled || !buffer || this.context.state !== 'running') return Promise.resolve();
    return new Promise((resolve) => {
      const source = this.context.createBufferSource();
      source.buffer = buffer;
      source.connect(this.context.destination);
      let finished = false;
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
        resolve();
      };
      const cancel = this.scheduler.after(Math.ceil(buffer.duration * 1000) + 500, () =>
        finish(true),
      );
      source.onended = () => finish(false);
      source.start();
      started?.();
    });
  }
}
