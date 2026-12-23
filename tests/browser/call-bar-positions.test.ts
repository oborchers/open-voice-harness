import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LiveEvent } from '@ovh/core/contracts';
import { FakeLive } from '@ovh/live';
import { chromium, type Page } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';

const config = `config_version=1
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
transport="websocket"
responsesModel="fake"
[profile.dispatcher]
adapter="openai"
model="text-route-2026"
api_key="env:OPENAI_API_KEY"
`;
const screenshots = process.env['OVH_SCREENSHOT_DIR'];

/** A provider that can play controlled audio, so the call can be listening or speaking. */
class SpeakingLive extends FakeLive {
  private watcher?: (event: LiveEvent) => void;
  private gen = 0;
  override connect(input: Parameters<FakeLive['connect']>[0]): void {
    this.gen = input.providerGen;
    super.connect(input);
  }
  override subscribe(listener: (event: LiveEvent) => void) {
    this.watcher = listener;
    return super.subscribe(listener);
  }
  play() {
    for (let position = 0; position < 120_000; position += 2400) {
      const samples = Int16Array.from({ length: 2400 }, (_, i) =>
        Math.round(Math.sin((position + i) / 18) * 8000),
      );
      this.watcher?.({
        type: 'audio',
        providerGen: this.gen,
        attribution: 'unknown',
        segment: 0,
        position,
        audio: Buffer.from(samples.buffer).toString('base64'),
      });
    }
  }
}

function microphone() {
  navigator.mediaDevices.getUserMedia = () =>
    Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
}

const keys = ['Mute microphone', 'Turn sound off', 'Interrupt', 'End call'] as const;
const dock = (page: Page) => page.getByRole('region', { name: 'Current call' });
const header = (page: Page) => page.locator('main > header');

async function positions(page: Page) {
  const found: Record<string, { x: number; y: number; width: number; height: number }> = {};
  for (const name of keys)
    found[name] = (await dock(page).getByRole('button', { name, exact: true }).boundingBox())!;
  return found;
}

for (const size of [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
]) {
  test(`the call bar keeps every key in place while the assistant listens and speaks at ${size.width}x${size.height}`, async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-call-bar-'));
    const home = join(cwd, 'home');
    mkdirSync(home);
    writeFileSync(join(home, 'config.toml'), config);
    const live = new SpeakingLive();
    const runtime = startTestRuntime(
      { home, cwd, port: 0 },
      { live: () => live, liveModelGet: () => Promise.resolve({ data: [] }) },
    );
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ baseURL: runtime.url, viewport: size });
      page.setDefaultTimeout(7500);
      await page.addInitScript(microphone);
      await page.goto('/');
      await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
      const interrupt = dock(page).getByRole('button', { name: 'Interrupt', exact: true });
      await interrupt.waitFor();
      await header(page).getByLabel('Call duration').waitFor();
      const phone = size.width < 700;
      // More and the call time live in the header; the call bar has neither.
      expect(await dock(page).getByRole('button', { name: 'More' }).count()).toBe(0);
      expect(await header(page).getByLabel('Call duration').count()).toBe(1);
      expect(await header(page).getByRole('button', { name: /^More/ }).count()).toBe(phone ? 1 : 0);
      expect(await dock(page).getByText('Assistant speaking').isVisible()).toBe(false);
      // The model choice from the field stays available during a call.
      expect(await page.getByRole('button', { name: 'Model and reasoning' }).isVisible()).toBe(
        true,
      );
      // Nothing to interrupt: the key stays, inactive.
      expect(await interrupt.isDisabled()).toBe(true);
      const listening = await positions(page);
      if (screenshots)
        await page.screenshot({
          path: join(screenshots, `listening-${size.width}x${size.height}.png`),
        });

      live.play();
      await page.waitForFunction(() =>
        [...document.querySelectorAll('button')].some(
          (node) => node.getAttribute('aria-label') === 'Interrupt' && !node.disabled,
        ),
      );
      expect(await positions(page)).toEqual(listening);
      if (screenshots)
        await page.screenshot({
          path: join(screenshots, `speaking-${size.width}x${size.height}.png`),
        });

      // The file list is no longer in the conversation; it is an area of its own.
      expect(await page.getByLabel('Conversation files').count()).toBe(0);
      if (phone) {
        await header(page).getByRole('button', { name: /^More/ }).click();
        if (screenshots)
          await page.screenshot({ path: join(screenshots, 'more-menu-390x844.png') });
        await page.getByRole('menuitem', { name: /^Texts and files/ }).waitFor();
        await page.keyboard.press('Escape');
        // The keyboard shrinks the visible area; nothing overlaps and the keys stay in line.
        await page.setViewportSize({ width: 390, height: 420 });
        await page.getByLabel('Choose files').setInputFiles({
          name: 'IMG_2368.jpeg',
          mimeType: 'image/jpeg',
          buffer: Buffer.from('test'),
        });
        await page.getByRole('textbox', { name: 'Message' }).focus();
        expect(await interrupt.isVisible()).toBe(true);
        if (screenshots) await page.screenshot({ path: join(screenshots, 'keyboard-390x420.png') });
        await page.setViewportSize(size);
      } else {
        await header(page)
          .getByRole('button', { name: /^Usage/ })
          .click();
        await page.getByRole('complementary', { name: 'Call cost' }).waitFor();
        if (screenshots) await page.screenshot({ path: join(screenshots, 'usage-1440x900.png') });
      }
      await dock(page).getByRole('button', { name: 'End call', exact: true }).click();
      // An attached file keeps the field's one action as Send; the phone key returns without it.
      if (phone) await page.getByRole('button', { name: 'Remove IMG_2368.jpeg' }).click();
      await page.getByRole('button', { name: 'Start call', exact: true }).waitFor();
    } finally {
      await browser.close();
      runtime.close();
      rmSync(cwd, { force: true, recursive: true });
    }
  }, 60_000);
}
