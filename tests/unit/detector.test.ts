import { expect, test } from 'bun:test';
import { SileroDetector } from '../../apps/web/audio/detector';
import type { ProbabilityModel, SpeechEvent } from '../../apps/web/audio/detector';

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
test('v6 detector rejects isolated frames, confirms on two frames and releases after 800 ms', async () => {
  let probability = 0;
  let releases = 0;
  let resets = 0;
  const speech: SpeechEvent[] = [];
  const model: ProbabilityModel = {
    probability: () => Promise.resolve(probability),
    reset() {
      resets++;
    },
    close() {
      releases++;
      return Promise.resolve();
    },
  };
  const detector = new SileroDetector(
    model,
    { implementation: 'silero' },
    {
      speech: (event) => speech.push(event),
      error() {
        throw new Error('Unexpected detector error');
      },
      now: () => 100,
    },
  );
  const frame = async (value: number, count: number) => {
    probability = value;
    for (let i = 0; i < count; i++) {
      detector.process(new Float32Array(512));
      await settle();
    }
  };
  await frame(0.9, 1);
  expect(speech).toEqual([]);
  await frame(0.1, 1);
  await frame(0.9, 2);
  expect(speech).toEqual([{ speaking: true, probability: 0.9, time: 100, mode: 'barge-in' }]);
  await frame(0.1, 24);
  expect(speech.at(-1)?.speaking).toBe(true);
  await frame(0.1, 1);
  expect(speech.at(-1)?.speaking).toBe(false);
  detector.setMode('wake');
  await frame(0.9, 2);
  expect(speech.at(-1)?.mode).toBe('wake');
  await frame(0.1, 25);
  await frame(0.9, 1);
  await frame(0.1, 25);
  expect(speech.at(-1)?.speaking).toBe(false);
  expect(resets).toBeGreaterThan(0);
  await detector.close();
  await detector.close();
  expect(releases).toBe(1);
  expect(detector.process(new Float32Array(512))).toBe(false);
});
test('detector bounds slow inference, rejects malformed frame sizes and closes after an in-flight call', async () => {
  let errors = 0;
  let resolve!: (value: number) => void;
  let closed = false;
  const inference = new Promise<number>((done) => {
    resolve = done;
  });
  const detector = new SileroDetector(
    {
      probability: () => inference,
      reset() {},
      close() {
        closed = true;
        return Promise.resolve();
      },
    },
    {
      implementation: 'silero',
      startThreshold: 0.8,
      endThreshold: 0.3,
      minSpeechMs: 96,
      redemptionMs: 200,
    },
    {
      speech() {
        throw new Error('Closed model must not emit speech');
      },
      error() {
        errors++;
      },
      now: () => 0,
    },
  );
  expect(detector.process(new Float32Array(1))).toBe(false);
  for (let i = 0; i < 9; i++) expect(detector.process(new Float32Array(512))).toBe(true);
  expect(detector.process(new Float32Array(512))).toBe(false);
  expect(errors).toBe(2);
  const done = detector.close();
  expect(closed).toBe(false);
  resolve(0.9);
  await done;
  expect(closed).toBe(true);
});
test('inference errors fail the detector visibly without fabricating speech', async () => {
  let errors = 0;
  const detector = new SileroDetector(
    {
      probability: () => Promise.reject(new Error('synthetic inference failure')),
      reset() {},
      close: () => Promise.resolve(),
    },
    { implementation: 'silero' },
    {
      speech() {
        throw new Error('No speech expected');
      },
      error() {
        errors++;
      },
      now: () => 0,
    },
  );
  detector.process(new Float32Array(512));
  await settle();
  expect(errors).toBe(1);
  await detector.close();
});

test('profile durations round up and require consecutive threshold frames', async () => {
  let value = 0.9;
  const events: boolean[] = [];
  const detector = new SileroDetector(
    { probability: () => Promise.resolve(value), reset() {}, close: () => Promise.resolve() },
    {
      implementation: 'silero',
      minSpeechMs: 64.1,
      redemptionMs: 32.1,
    },
    {
      speech: (event) => events.push(event.speaking),
      error: () => {
        throw new Error('unexpected');
      },
      now: () => 0,
    },
  );
  const frame = async (probability: number, count: number) => {
    value = probability;
    for (let i = 0; i < count; i++) {
      detector.process(new Float32Array(512));
      await settle();
    }
  };
  await frame(0.9, 2);
  expect(events).toEqual([]);
  await frame(0.5, 1);
  await frame(0.9, 2);
  expect(events).toEqual([]);
  await frame(0.9, 1);
  expect(events).toEqual([true]);
  await frame(0.1, 1);
  await frame(0.5, 1);
  await frame(0.1, 1);
  expect(events).toEqual([true]);
  await frame(0.1, 1);
  expect(events).toEqual([true, false]);
  await detector.close();
});
