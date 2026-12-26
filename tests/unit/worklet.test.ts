import { expect, test } from 'bun:test';
import type { WorkletEvent } from '../../apps/web/audio/bridge';

test('real worklet wrapper frames the microphone for the detector and taps the RTC track', async () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ['AudioWorkletProcessor', 'registerProcessor', 'sampleRate', 'currentFrame'])
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  const messages: WorkletEvent[] = [];
  const port = {
    postMessage(event: WorkletEvent) {
      messages.push(event);
    },
  };
  const processors = new Map<string, typeof AudioWorkletProcessor>();
  Object.assign(globalThis, {
    sampleRate: 24000,
    currentFrame: 48000,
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
    expect(messages).toEqual([]);
    for (let block = 0; block < 10; block++)
      processor.process([[new Float32Array(128).fill(0.1)]], []);
    // 1280 samples at 24 kHz are 853 at the detector's 16 kHz, so one frame of 512 is complete.
    expect(messages).toMatchObject([{ type: 'vad' }]);
    expect(messages[0]!.type === 'vad' && messages[0]!.frame).toHaveLength(512);
    const rtc = new (processors.get('ovh-hearing-rtc')!)();
    rtc.process([], []);
    rtc.process([[Float32Array.of(0.25, -0.5)]], []);
    expect(messages.at(-1)).toEqual({
      type: 'hearing-output',
      frame: 48000,
      rate: 24000,
      pcm: Uint8Array.of(0, 32, 0, 192),
    });
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
