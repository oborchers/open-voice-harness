import { expect, test } from 'bun:test';
import type { WorkletControl, WorkletEvent } from '../../apps/web/audio/bridge';
import type { AudioWelcome, AudioPacket } from '@ovh/core/contracts';

test('real worklet wrapper shares capture, renders stereo, reports flush frame and exposes a bounded prefix', async () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ['AudioWorkletProcessor', 'registerProcessor', 'sampleRate', 'currentFrame'])
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  const messages: WorkletEvent[] = [];
  const port = {
    onmessage: undefined as ((event: { data: WorkletControl }) => void) | undefined,
    postMessage(event: WorkletEvent) {
      messages.push(event);
    },
  };
  let Processor: typeof AudioWorkletProcessor | undefined;
  Object.assign(globalThis, {
    sampleRate: 24000,
    currentFrame: 0,
    AudioWorkletProcessor: class {
      readonly port = port;
    },
    registerProcessor(name: string, value: typeof AudioWorkletProcessor) {
      expect(name).toBe('ovh-audio');
      Processor = value;
    },
  });
  try {
    await import('../../apps/web/worklet');
    const processor = new Processor!();
    processor.process([], []);
    const welcome: AudioWelcome = {
      type: 'welcome',
      clientGen: 1,
      providerGen: 1,
      playbackEpoch: 1,
      detector: { implementation: 'silero' },
      player: {},
      earcons: true,
      strings: {},
    };
    port.onmessage!({ data: { type: 'configure', welcome } });
    const packet: AudioPacket = {
      header: {
        version: 1,
        clientGen: 1,
        providerGen: 1,
        playbackEpoch: 1,
        segment: 0,
        position: 0,
        sampleRate: 24000,
        samples: 4800,
      },
      samples: new Int16Array(4800).fill(10000),
    };
    port.onmessage!({ data: { type: 'packet', packet, time: 0 } });
    const output = [new Float32Array(128), new Float32Array(128)];
    processor.process([[new Float32Array(128)]], [output]);
    expect(output[0]).toEqual(output[1]);
    expect(output[0]![0]).toBeGreaterThan(0);
    for (let frame = 128; frame < 2000; frame += 128) {
      Object.assign(globalThis, { currentFrame: frame });
      processor.process([[new Float32Array(128).fill(0.1)]], [output]);
    }
    expect(messages.some((event) => event.type === 'mic' && event.samples.length === 480)).toBe(
      true,
    );
    expect(messages.some((event) => event.type === 'vad' && event.frame.length === 512)).toBe(true);
    port.onmessage!({ data: { type: 'position' } });
    expect(messages.at(-1)).toMatchObject({ type: 'position', progress: { samplePosition: 2048 } });
    port.onmessage!({ data: { type: 'prefix' } });
    expect(messages.at(-1)).toMatchObject({ type: 'prefix' });
    port.onmessage!({
      data: {
        type: 'speech',
        event: { speaking: false, probability: 0.1, time: 100, mode: 'barge-in' },
      },
    });
    port.onmessage!({ data: { type: 'stop', requestedFrame: 1900 } });
    Object.assign(globalThis, { currentFrame: 2048 });
    processor.process([], [output]);
    expect(messages.at(-1)).toMatchObject({
      type: 'stop',
      stop: { epoch: 2, requestedFrame: 1900, flushFrame: 2048, sampleRate: 24000 },
    });
    expect(output.every((channel) => channel.every((n) => n === 0))).toBe(true);
    Object.assign(globalThis, { currentFrame: 24000 });
    processor.process([], [output]);
    expect(messages.at(-1)).toMatchObject({
      type: 'progress',
      frame: 24000,
      quantum: 128,
      rate: 24000,
    });
    Object.assign(globalThis, { currentFrame: 48000 });
    processor.process([], []);
    expect(messages.at(-1)).toMatchObject({ type: 'progress', quantum: 0 });
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
