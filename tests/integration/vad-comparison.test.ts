import { afterAll, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import * as ort from 'onnxruntime-web/wasm';
import { FrameProcessor, Message } from '@ricky0123/vad-web';
import { sileroModel } from '../../apps/web/platform/model';
import { SpeechSuspicion } from '../../apps/web/audio/speech-suspicion';
import { SileroDetector } from '../../apps/web/audio/detector';
import type { SpeechEvent } from '../../apps/web/audio/detector';
import manifest from '../../apps/web/assets.lock.json';

// The WASM runtime replaces the global Worker with Node's, which later files in the same
// test process cannot use.
const { Worker: bunWorker } = globalThis;
afterAll(() => {
  globalThis.Worker = bunWorker;
});

// Real, local WASM on identical PCM. No listener, microphone, network or paid provider.
test('official v6.3 and v5 compare speech, silence, music and simulated loudspeaker echo', async () => {
  const models = [
    {
      name: 'v5',
      file: 'node_modules/@ricky0123/vad-web/dist/silero_vad_v5.onnx',
      hash: '2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f',
    },
    { name: 'v6.3', file: 'apps/web/vendor/silero_vad_v6.3.onnx', hash: manifest[0]!.sha256 },
  ];
  const results: object[] = [];
  for (const spec of models) {
    const bytes = await Bun.file(spec.file).arrayBuffer();
    expect(createHash('sha256').update(new Uint8Array(bytes)).digest('hex')).toBe(spec.hash);
    const model = await sileroModel(bytes, ort, resolve('node_modules/onnxruntime-web/dist') + '/');
    try {
      for (const name of ['speech', 'speech-quiet', 'silence', 'music', 'echo']) {
        const bytes = await Bun.file(
          `tests/fixtures/vad/${name === 'speech-quiet' ? 'speech' : name}.wav`,
        ).arrayBuffer();
        const view = new DataView(bytes);
        let offset = 12;
        while (view.getUint32(offset, false) !== 0x64617461)
          offset += 8 + view.getUint32(offset + 4, true);
        const pcm = new Int16Array(bytes, offset + 8, view.getUint32(offset + 4, true) / 2);
        const scale = name === 'speech-quiet' ? 0.1 : 1;
        const onset = pcm.findIndex((sample) => Math.abs(sample) > 327) / 16;
        model.reset();
        const probabilities: number[] = [];
        for (let i = 0; i < pcm.length; i += 512) {
          const frame = Float32Array.from(
            { length: 512 },
            (_, n) => (scale * (pcm[i + n] ?? 0)) / 32768,
          );
          probabilities.push(await model.probability(frame));
        }
        for (const candidate of spec.name === 'v5' ? [0] : [0, 64, 96]) {
          const events: SpeechEvent[] = [];
          let time = 0;
          let probability = 0;
          const ducks: number[] = [];
          const suspicion = new SpeechSuspicion(
            (speaking) => {
              if (speaking) ducks.push(time);
            },
            { implementation: 'silero', suspectMs: candidate || 64 },
          );
          const reference = new FrameProcessor(
            () => Promise.resolve({ isSpeech: probability, notSpeech: 1 - probability }),
            () => {},
            {
              positiveSpeechThreshold: 0.65,
              negativeSpeechThreshold: 0.35,
              minSpeechMs: 64,
              redemptionMs: 300,
              preSpeechPadMs: 0,
              submitUserSpeechOnPause: false,
            },
            32,
          );
          reference.resume();
          const detector = new SileroDetector(
            {
              probability: () => Promise.resolve(probability),
              reset() {},
              close: () => Promise.resolve(),
            },
            { implementation: 'silero', minSpeechMs: candidate || 64 },
            {
              probability: (value) => suspicion.observe(value),
              speech: (event) => events.push(event),
              error: () => {
                throw new Error('inference failed');
              },
              now: () => time,
            },
          );
          for (const value of probabilities) {
            time += 32;
            probability = value;
            if (candidate > 0) {
              detector.process(new Float32Array(512));
              for (let n = 0; n < 8; n++) await Promise.resolve();
            } else
              await reference.process(new Float32Array(512), (event) => {
                if (event.msg === Message.SpeechRealStart || event.msg === Message.SpeechEnd)
                  events.push({
                    speaking: event.msg === Message.SpeechRealStart,
                    probability,
                    time,
                    mode: 'barge-in',
                  });
              });
          }
          await detector.close();
          const starts = events.filter((event) => event.speaking);
          const result = {
            model: spec.name,
            settings: candidate ? `${candidate}/800` : '64/300',
            fixture: name,
            duckStarts: candidate ? ducks.length : null,
            onsetToDuckMs:
              candidate && ducks.length && onset >= 0 ? Math.round(ducks[0]! - onset) : null,
            durationMs: pcm.length / 16,
            starts: starts.length,
            // All speech starts have user-speech ground truth, including after a pause.
            falseStops: name.startsWith('speech') ? 0 : starts.length,
            onsetToStopMs: starts.length && onset >= 0 ? Math.round(starts[0]!.time - onset) : null,
          };
          results.push(result);
          if (name.startsWith('speech')) {
            expect(starts.length).toBeGreaterThan(0);
            if (candidate === 64) {
              expect(result.onsetToStopMs!).toBeLessThan(150);
              expect(result.onsetToDuckMs!).toBeLessThanOrEqual(result.onsetToStopMs!);
            }
          }
          if (name === 'silence' || (name === 'music' && spec.name === 'v6.3'))
            expect(starts).toHaveLength(0);
          if (name === 'echo') expect(starts.length).toBeGreaterThan(0);
        }
      }
    } finally {
      await model.close();
    }
  }
  console.log('VAD comparison:', JSON.stringify(results));
}, 30000);
