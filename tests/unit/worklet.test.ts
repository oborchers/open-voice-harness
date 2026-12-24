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
  const processors = new Map<string, typeof AudioWorkletProcessor>();
  Object.assign(globalThis, {
    sampleRate: 24000,
    currentFrame: 0,
    AudioWorkletProcessor: class {
      readonly port = port;
    },
    registerProcessor(name: string, value: typeof AudioWorkletProcessor) {
      processors.set(name, value);
    },
  });
  try {
    await import('../../apps/web/worklet');
    const processor = new (processors.get('ovh-audio')!)();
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
    expect(messages.some((event) => event.type === 'hearing-output')).toBe(false);
    port.onmessage!({ data: { type: 'duck', speaking: true, time: 0 } });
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
    port.onmessage!({ data: { type: 'duck-policy', allowed: false } });
    port.onmessage!({ data: { type: 'prefix' } });
    expect(messages.at(-1)).toMatchObject({ type: 'prefix' });
    port.onmessage!({ data: { type: 'power', state: 'closed' } });
    const beforeSleep = messages.filter((event) => event.type === 'mic').length;
    for (let frame = 0; frame < 5; frame++)
      processor.process(
        [[Float32Array.from({ length: 480 }, (_, i) => (i === 0 ? 0.75 : 0.25))]],
        [output],
      );
    expect(messages.filter((event) => event.type === 'mic')).toHaveLength(beforeSleep);
    port.onmessage!({ data: { type: 'prefix' } });
    const prefix = messages.at(-1) as Extract<WorkletEvent, { type: 'prefix' }>;
    port.onmessage!({ data: { type: 'power', state: 'active' } });
    const onset = messages.filter((event) => event.type === 'mic').at(-1)!;
    expect(messages.at(-1)).toMatchObject({ type: 'wake', prefixSamples: onset.samples.length });
    expect(onset.type).toBe('mic');
    expect(onset.samples).toEqual(
      Int16Array.from(prefix.samples, (sample) => Math.round(sample * 32768)),
    );
    expect(onset.samples).toContain(24576);
    port.onmessage!({ data: { type: 'power', state: 'active' } });
    expect(messages.filter((event) => event.type === 'mic').at(-1)).toBe(onset);
    processor.process([[new Float32Array(480).fill(0.5)]], [output]);
    const continuation = messages.filter((event) => event.type === 'mic').at(-1)!;
    expect(continuation).toMatchObject({
      type: 'mic',
      position: onset.position + onset.samples.length,
    });
    expect(continuation.samples).toEqual(new Int16Array(480).fill(16384));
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
    expect(output[0]![0]).toBeGreaterThan(0);
    expect(output[0]![119]).toBe(0);
    expect(output[0]).toEqual(output[1]);
    Object.assign(globalThis, { currentFrame: 24000 });
    processor.process([], [output]);
    expect(messages.at(-1)).toMatchObject({
      type: 'progress',
      frame: 24000,
      quantum: 128,
      rate: 24000,
      playing: false,
      renderDelayMs: 0,
    });
    Object.assign(globalThis, { currentFrame: 48000 });
    processor.process([], []);
    expect(messages.at(-1)).toMatchObject({ type: 'progress', quantum: 0 });
    const loudest = () => {
      const before = messages.length;
      processor.process([[new Float32Array(480).fill(0.5)]], [output]);
      const heard = messages
        .slice(before)
        .flatMap((event) => (event.type === 'mic' ? [...event.samples] : []));
      return Math.max(...heard);
    };
    port.onmessage!({ data: { type: 'configure', welcome } });
    port.onmessage!({ data: { type: 'learn-echo' } });
    expect(loudest()).toBeGreaterThan(16000);
    port.onmessage!({ data: { type: 'packet', packet, time: 0 } });
    processor.process([], [output]);
    // The first frame can still hold samples from before the voice started.
    loudest();
    expect(loudest()).toBe(0);
    port.onmessage!({ data: { type: 'configure', welcome: { ...welcome, hearingCapture: true } } });
    port.onmessage!({ data: { type: 'packet', packet, time: 2000 } });
    processor.process([], [output]);
    const rendered = messages.filter((event) => event.type === 'hearing-output').at(-1)!;
    expect(rendered).toMatchObject({
      frame: 48000,
      rate: 24000,
      progress: { samplePosition: 128 },
    });
    const recorded = new DataView(rendered.pcm.buffer);
    expect(recorded.getInt16(0, true)).toBe(Math.round(output[0]![0]! * 32768));
    port.onmessage!({ data: { type: 'stop', requestedFrame: 48000 } });
    processor.process([], [output]);
    const flushed = messages.filter((event) => event.type === 'hearing-output').at(-1)!;
    expect(new DataView(flushed.pcm.buffer).getInt16(238, true)).toBe(0);
    expect(flushed.progress?.samplePosition).toBeUndefined();
    const rtc = new (processors.get('ovh-hearing-rtc')!)();
    rtc.process([[Float32Array.of(0.25, -0.5)]], []);
    expect(messages.at(-1)).toMatchObject({
      type: 'hearing-output',
      frame: 48000,
      rate: 24000,
      pcm: Uint8Array.of(0, 32, 0, 192),
    });

    // Provider mode reports local speech without giving it ownership of the hard stop.
    for (const interruptionSource of ['provider', 'local'] as const) {
      port.onmessage!({ data: { type: 'configure', welcome: { ...welcome, interruptionSource } } });
      port.onmessage!({ data: { type: 'packet', packet, time: 2000 } });
      Object.assign(globalThis, { currentFrame: 48000 });
      processor.process([], [output]);
      const stops = messages.filter((event) => event.type === 'stop').length;
      port.onmessage!({
        data: {
          type: 'speech',
          event: { speaking: true, probability: 1, time: 2000, mode: 'barge-in' },
        },
      });
      Object.assign(globalThis, { currentFrame: 48128 });
      processor.process([], [output]);
      expect(messages.filter((event) => event.type === 'stop')).toHaveLength(stops);
      port.onmessage!({ data: { type: 'confirm-speech', time: 2005 } });
      Object.assign(globalThis, { currentFrame: 48256 });
      processor.process([], [output]);
      expect(messages.filter((event) => event.type === 'stop').length - stops).toBe(
        interruptionSource === 'local' ? 1 : 0,
      );
      if (interruptionSource === 'provider')
        expect(output[0]!.some((sample) => sample > 0)).toBe(true);
    }
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
