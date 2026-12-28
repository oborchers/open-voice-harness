/**
 * No browser of the tests reaches a speaker. Every case reads a property: it renders off line,
 * plays nothing with a source and speaks an empty text, so it stays quiet even when it fails.
 */
import { expect, test } from 'bun:test';
import type { BrowserType, Page } from 'playwright';
import { chromium, webkit } from './engines';

async function inPage(engine: BrowserType, check: (page: Page) => Promise<void>) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage();
    await page.goto('data:text/html,<body></body>');
    await check(page);
  } finally {
    await browser.close();
  }
}

test('headless Chromium runs with its mute switch', async () => {
  // Chromium tells its command line only to a launch that enables automation.
  const browser = await chromium.launch({ args: ['--enable-automation'] });
  try {
    const session = await browser.newBrowserCDPSession();
    const command = await session.send('Browser.getBrowserCommandLine');
    expect(command.arguments).toContain('--mute-audio');
  } finally {
    await browser.close();
  }
}, 30_000);

for (const engine of [chromium, webkit])
  test(`speech has no volume in ${engine.name()}`, async () => {
    await inPage(engine, async (page) => {
      const volume = await page.evaluate(() => {
        const utterance = new SpeechSynthesisUtterance('');
        speechSynthesis.speak(utterance);
        speechSynthesis.cancel();
        return utterance.volume;
      });
      expect(volume).toBe(0);
    });
  }, 30_000);

test('Web Audio reaches the output of WebKit as silence', async () => {
  await inPage(webkit, async (page) => {
    const peak = await page.evaluate(async () => {
      const context = new OfflineAudioContext(1, 4800, 48000);
      const tone = context.createOscillator();
      tone.connect(context.destination);
      tone.start();
      const samples = (await context.startRendering()).getChannelData(0);
      return samples.reduce((highest, sample) => Math.max(highest, Math.abs(sample)), 0);
    });
    expect(peak).toBe(0);
  });
}, 30_000);

test('media elements of WebKit stay muted while the page reads what it set', async () => {
  await inPage(webkit, async (page) => {
    const elements = await page.evaluate(() => {
      const created = document.createElement('audio');
      created.muted = false;
      const constructed = new Audio();
      document.body.innerHTML = '<video></video><video></video>';
      const [played, started] = document.querySelectorAll('video');
      void played!.play().catch(() => undefined);
      // A parsed element that starts by itself only tells the page by its event.
      started!.dispatchEvent(new Event('play'));
      return [created, constructed, played!, started!].map((element) => ({
        asked: element.muted,
        silent: element.matches(':muted'),
      }));
    });
    const hushed = { asked: false, silent: true };
    expect(elements).toEqual([hushed, hushed, hushed, hushed]);
  });
}, 30_000);
