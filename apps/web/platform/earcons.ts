export type AudioAsset = (path: string) => Promise<ArrayBuffer>;

export class Earcons {
  private readonly buffers = new Map<string, AudioBuffer>();
  private enabled = false;
  constructor(
    private readonly context: AudioContext,
    private readonly asset: AudioAsset,
  ) {}
  async configure(enabled: boolean, paths: { [key: string]: string }): Promise<void> {
    this.enabled = enabled;
    this.buffers.clear();
    if (!enabled) return;
    await Promise.all(
      Object.entries(paths).map(async ([name, path]) => {
        this.buffers.set(name, await this.context.decodeAudioData(await this.asset(path)));
      }),
    );
  }
  play(name: string): Promise<void> {
    const buffer = this.buffers.get(name);
    if (!this.enabled || !buffer || this.context.state !== 'running') return Promise.resolve();
    return new Promise((resolve) => {
      const source = this.context.createBufferSource();
      source.buffer = buffer;
      source.connect(this.context.destination);
      source.onended = () => {
        source.disconnect();
        resolve();
      };
      source.start();
    });
  }
}
