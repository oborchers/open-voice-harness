/** Free browser probe: real client socket and ONNX, synthetic provider, no API credentials. */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestRuntime as start } from '../fixtures/runtime';
import type { AudioPacket, LiveEvent } from '@ovh/core/contracts';
import { relayDefinition, RelayLive } from '../fixtures/relay-live';

const burst = process.argv.includes('--burst');
const trim = !process.argv.includes('--keep-silence');
const burstChunkSamples = 36_000;
const burstSamples = 3 * burstChunkSamples;
const silenceSamples = 2 * 14400;
const root = mkdtempSync(join(tmpdir(), 'ovh-browser-'));
const home = join(root, 'global');
mkdirSync(home);
writeFileSync(
  join(home, 'config.toml'),
  `config_version=1\n[profile]\nprompt="Synthetic browser probe"\n[profile.live]\nadapter="relay"\n[profile.dispatcher]\nadapter = "openai"\nmodel = "fake"\napi_key = "env:OPENAI_API_KEY"\n[profile.player]\ntrimBacklogSilence = ${trim}\n`,
);
/** Speaks a tone, or one early burst, into the call and pauses after the caller spoke. */
class ProbeLive extends RelayLive {
  private readonly probes = new Set<(event: LiveEvent) => void>();
  private interval: ReturnType<typeof setInterval> | undefined;
  private providerGen = 0;
  private segment = 0;
  private position = 0;
  private lastSpeech = 0;
  private needsQuiet = false;
  private quietUntil = 0;

  override subscribe(listener: (event: LiveEvent) => void): () => void {
    this.probes.add(listener);
    const unsubscribe = super.subscribe(listener);
    return () => {
      this.probes.delete(listener);
      unsubscribe();
    };
  }
  override connect(input: Parameters<RelayLive['connect']>[0]): void {
    this.providerGen = input.providerGen;
    super.connect(input);
    queueMicrotask(() => (burst ? this.emitBurst() : this.speak()));
  }
  override sendAudio(frame: AudioPacket): boolean {
    if (frame.samples.some((sample) => Math.abs(sample) > 1000)) {
      this.lastSpeech = Date.now();
      this.needsQuiet = true;
    }
    return super.sendAudio(frame);
  }
  override close(): void {
    clearInterval(this.interval);
    super.close();
  }
  private speak(): void {
    this.interval = setInterval(() => {
      const now = Date.now();
      if (this.needsQuiet && now - this.lastSpeech >= 700) {
        this.needsQuiet = false;
        this.quietUntil = now + 200;
      }
      const start = this.position;
      this.play(
        Int16Array.from({ length: 2400 }, (_, i) =>
          now < this.quietUntil ? 0 : Math.sin(((start + i) * 2 * Math.PI * 220) / 24000) * 8000,
        ),
      );
    }, 100);
  }
  /** A burst exceeds both the browser's old two-second ring and the socket high-water mark. */
  private emitBurst(): void {
    for (let start = 0; start < burstSamples; start += burstChunkSamples) {
      const samples = Int16Array.from({ length: burstChunkSamples }, (_, offset) => {
        const i = start + offset;
        if (i < 14_400 || (i >= 48_000 && i < 62_400)) return 0;
        // Start audible output at 600 ms so the worklet reports progress within the first second.
        const amplitude = i >= 24_000 && i < 48_000 ? 28 : 8000;
        return Math.sin((i * 2 * Math.PI * 220) / 24000) * amplitude;
      });
      // One event carries at most one second of audio.
      for (let offset = 0; offset < samples.length; offset += 24_000)
        this.play(samples.slice(offset, offset + 24_000));
    }
  }
  private play(samples: Int16Array): void {
    const event: LiveEvent = {
      type: 'audio',
      providerGen: this.providerGen,
      attribution: 'unknown',
      segment: this.segment++,
      position: this.position,
      responseId: 'probe-answer',
      turnId: 0,
      audio: Buffer.from(samples.buffer).toString('base64'),
    };
    this.position += samples.length;
    for (const listener of this.probes) listener(event);
  }
}
const runtime = start(
  { cwd: root, home, port: 0 },
  { liveDefinitions: [relayDefinition(() => new ProbeLive())] },
);
const fixture = process.argv.slice(2).find((arg) => !arg.startsWith('--'));
const media = Bun.serve({
  hostname: '127.0.0.1',
  port: 0,
  fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === '/burst' && burst) {
      const receipts = runtime.store.events(0).filter((event) => event.type === 'playback.receipt');
      return Response.json(
        { burstSamples, silenceSamples, trim, receipts },
        {
          headers: { 'Access-Control-Allow-Origin': '*' },
        },
      );
    }
    if (pathname === '/speech.wav' && fixture)
      return new Response(Bun.file(fixture), { headers: { 'Access-Control-Allow-Origin': '*' } });
    return new Response('No fixture', { status: 404 });
  },
});
console.log(
  JSON.stringify({
    url: runtime.url,
    speech: `http://127.0.0.1:${media.port}/speech.wav`,
    ...(burst ? { playback: `http://127.0.0.1:${media.port}/burst` } : {}),
  }),
);
const close = () => {
  runtime.close();
  void media.stop(true);
  rmSync(root, { recursive: true, force: true });
  process.exit(0);
};
process.once('SIGINT', close);
process.once('SIGTERM', close);
