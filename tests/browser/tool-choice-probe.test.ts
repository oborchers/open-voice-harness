/** The caller of a paid run: the web app in a real browser, against the local replacement. */
import { expect, test } from 'bun:test';
import { chromium } from 'playwright';
import { installMicrophone } from '../live/browser-voice';
import { probeCases } from '../live/tool-choice/cases';
import { browserClient } from '../live/tool-choice/client';
import { providerIds } from '../live/tool-choice/providers';
import { runOnce } from '../live/tool-choice/run';
import { replacementTiming } from '../live/tool-choice/session';

for (const provider of providerIds) {
  test(`the probe types into a ${provider} call of the web app`, async () => {
    const result = await runOnce({
      provider,
      probe: probeCases[0]!,
      secret: () => undefined,
      connect: browserClient,
      timing: { ...replacementTiming, readyMs: 20000, maxMs: 15000, quietMs: 1000 },
      maxCostUsd: 0.1,
      replacement: 'faithful',
    });
    expect({ failures: result.failures, errors: result.errors }).toEqual({
      failures: [],
      errors: [],
    });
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
