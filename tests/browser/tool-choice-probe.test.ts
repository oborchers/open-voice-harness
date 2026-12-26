/** The caller of a paid run: the web app in a real browser, against the local replacement. */
import { expect, test } from 'bun:test';
import { chromium } from 'playwright';
import { installMicrophone } from '../live/browser-voice';
import { probeCases } from '../live/tool-choice/cases';
import { browserClient } from '../live/tool-choice/client';
import { providerIds } from '../live/tool-choice/providers';
import { runOnce } from '../live/tool-choice/run';
import { replacementTiming } from '../live/tool-choice/session';
import { dataPeer } from './data-peer';

/** Half a second of a tone, standing in for a recording. */
const recording = () =>
  Int16Array.from({ length: 12000 }, (_, i) => Math.round(Math.sin(i / 8) * 8000));

for (const provider of providerIds)
  for (const input of ['speech', 'typed'] as const) {
    const how = input === 'speech' ? 'speaks' : 'types';
    test(`the probe ${how} into a ${provider} call of the web app`, async () => {
      let heard = 0;
      const result = await runOnce({
        input,
        recording,
        provider,
        probe: probeCases[0]!,
        secret: () => undefined,
        // Gemini's data channel needs a real peer, which the replacement's page plays.
        connect: async (url) => {
          const client = await browserClient(url, dataPeer);
          return {
            ...client,
            async close() {
              heard = await client.received();
              await client.close();
            },
          };
        },
        timing: { ...replacementTiming, readyMs: 20000, maxMs: 15000, quietMs: 1000 },
        maxCostUsd: 0.1,
        replacement: 'faithful',
      });
      expect({ failures: result.failures, errors: result.errors }).toEqual({
        failures: [],
        errors: [],
      });
      // The page's microphone arrives at the peer that stands in for Google.
      if (provider === 'gemini-live')
        expect({ input, heard: heard > 0.001 }).toEqual({ input, heard: input === 'speech' });
    }, 60000);
  }

test('the silent microphone of the probe keeps delivering audio', async () => {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  try {
    const page = await browser.newPage();
    await page.evaluate(installMicrophone);
    // GPT-Live's session time stands still without input, and a typed request is never answered.
    const frames = await page.evaluate(async () => {
      type Frames = { numberOfFrames: number; close(): void };
      const view = window as unknown as {
        microphone: MediaStream;
        MediaStreamTrackProcessor: new (options: { track: MediaStreamTrack }) => {
          readable: ReadableStream<Frames>;
        };
      };
      const track = view.microphone.getAudioTracks()[0]!;
      const reader = new view.MediaStreamTrackProcessor({ track }).readable.getReader();
      let count = 0;
      const end = Date.now() + 1500;
      while (Date.now() < end) {
        const late = new Promise<undefined>((done) => setTimeout(done, end - Date.now()));
        const next = await Promise.race([reader.read(), late]);
        if (!next?.value) break;
        count += next.value.numberOfFrames;
        next.value.close();
      }
      return count;
    });
    // At least half a second of the 48 kHz stream within 1.5 seconds.
    expect(frames).toBeGreaterThan(24000);
  } finally {
    await browser.close();
  }
}, 30000);

test('a recording reaches the microphone of the probe', async () => {
  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  try {
    const page = await browser.newPage();
    await page.evaluate(installMicrophone);
    const loudest = await page.evaluate(async (samples) => {
      const view = window as unknown as {
        microphone: MediaStream;
        speak(samples: number[]): Promise<void>;
      };
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      context.createMediaStreamSource(view.microphone).connect(analyser);
      await context.resume();
      const data = new Float32Array(analyser.fftSize);
      let peak = 0;
      const listen = setInterval(() => {
        analyser.getFloatTimeDomainData(data);
        peak = data.reduce((most, value) => Math.max(most, Math.abs(value)), peak);
      }, 20);
      await view.speak(samples);
      clearInterval(listen);
      return peak;
    }, Array.from(recording()));
    expect(loudest).toBeGreaterThan(0.1);
  } finally {
    await browser.close();
  }
}, 30000);
