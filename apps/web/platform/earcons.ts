import type { Scheduler } from '@ovh/core/contracts';
import { browserScheduler } from './network';

export type AudioAsset = (path: string) => Promise<ArrayBuffer>;

export class Earcons {
  private readonly buffers = new Map<string, AudioBuffer>();
  private enabled = false;
  private loopSource: AudioBufferSourceNode | undefined;
  constructor(
    private readonly context: AudioContext,
    private readonly asset: AudioAsset,
    private readonly scheduler: Scheduler = browserScheduler,
  ) {}
  async configure(enabled: boolean, paths: { [key: string]: string }): Promise<void> {
    this.stopLoop();
    this.enabled = enabled;
    this.buffers.clear();
    if (!enabled) return;
    await Promise.all(
      Object.entries(paths).map(async ([name, path]) => {
        if (!path) return;
        this.buffers.set(name, await this.context.decodeAudioData(await this.asset(path)));
      }),
    );
  }
  loop(name: string): void {
    this.stopLoop();
    const buffer = this.buffers.get(name);
    if (!this.enabled || !buffer || this.context.state !== 'running') return;
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.connect(this.context.destination);
    this.loopSource = source;
    source.start();
  }
  stopLoop(): void {
    const source = this.loopSource;
    this.loopSource = undefined;
    if (!source) return;
    source.stop();
    source.disconnect();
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
