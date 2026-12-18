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

/** Counts how often the page asks for the microphone: a second ask would be a new connection. */
function countedMicrophone() {
  (window as unknown as { mics: number }).mics = 0;
  navigator.mediaDevices.getUserMedia = () => {
    (window as unknown as { mics: number }).mics += 1;
    return Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
  };
}

const keys = ['Mute microphone', 'Turn sound off', 'Interrupt', 'End call'] as const;
const full = (page: Page) => page.getByRole('region', { name: 'Full screen call' });
const dock = (page: Page) => page.getByRole('region', { name: 'Current call' });
const header = (page: Page) => page.locator('main > header');

type Box = { x: number; y: number; width: number; height: number };

async function positions(page: Page) {
  const found: Record<string, Box> = {};
  for (const name of keys)
    found[name] = (await full(page)
      .getByRole('button', {
        name: name === keys[0] ? /^(Un)?mute microphone$/i : name,
        exact: name !== keys[0],
      })
      .boundingBox())!;
  return found;
}

function overlaps(a: Box, b: Box) {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function expectInside(box: Box, size: { width: number; height: number }) {
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(size.width);
  expect(box.y + box.height).toBeLessThanOrEqual(size.height);
}

function expectLargeKeysInReach(
  found: Record<string, Box>,
  size: { width: number; height: number },
) {
  const list = keys.map((name) => found[name]!);
  for (const box of list) {
    expect(box.width).toBeGreaterThanOrEqual(96);
    expect(box.height).toBeGreaterThanOrEqual(64);
    expectInside(box, size);
  }
  for (const [i, a] of list.entries())
    for (const b of list.slice(i + 1)) expect(overlaps(a, b)).toBe(false);
}

for (const scheme of ['light', 'dark'] as const)
  for (const size of [
    { width: 390, height: 844 },
    { width: 1440, height: 900 },
  ]) {
    test(`the full screen call keeps the call and shows large keys at ${size.width}x${size.height} in ${scheme}`, async () => {
      const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-fullscreen-'));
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
        const page = await browser.newPage({
          baseURL: runtime.url,
          viewport: size,
          colorScheme: scheme,
        });
        page.setDefaultTimeout(7500);
        await page.addInitScript(countedMicrophone);
        await page.goto('/');
        await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
        await dock(page).getByRole('button', { name: 'Interrupt', exact: true }).waitFor();
        await header(page).getByLabel('Call duration').waitFor();
        const opened = () => page.evaluate(() => (window as unknown as { mics: number }).mics);
        expect(await opened()).toBe(1);

        // The way in is in the header, not in the call bar.
        expect(await dock(page).getByRole('button', { name: 'Full screen call' }).count()).toBe(0);
        if (screenshots)
          await page.screenshot({
            path: join(screenshots, `entry-${size.width}x${size.height}-${scheme}.png`),
          });
        await header(page).getByRole('button', { name: 'Full screen call' }).click();
        await full(page).waitFor();
        expect(await full(page).getByRole('timer').isVisible()).toBe(true);
        expect(
          await full(page).getByRole('button', { name: 'Back to conversation' }).isVisible(),
        ).toBe(true);

        // The four keys keep the order of the call bar, sit in the lower half and are large.
        const listening = await positions(page);
        expectLargeKeysInReach(listening, size);
        const [mute, sound, interrupt, end] = keys.map((name) => listening[name]!);
        expect(mute!.y).toBe(sound!.y);
        expect(mute!.x).toBeLessThan(sound!.x);
        expect(interrupt!.y).toBe(end!.y);
        expect(interrupt!.x).toBeLessThan(end!.x);
        expect(interrupt!.y).toBeGreaterThan(mute!.y);
        expect(mute!.y).toBeGreaterThan(size.height / 3);
        const stop = full(page).getByRole('button', { name: 'Interrupt', exact: true });
        expect(await stop.isDisabled()).toBe(true);
        if (screenshots)
          await page.screenshot({
            path: join(
              screenshots,
              `fullscreen-listening-${size.width}x${size.height}-${scheme}.png`,
            ),
          });

        live.play();
        await page.waitForFunction(() =>
          [...document.querySelectorAll('[aria-label="Full screen call"] button')].some(
            (node) =>
              node.getAttribute('aria-label') === 'Interrupt' &&
              !(node as HTMLButtonElement).disabled,
          ),
        );
        expect(await positions(page)).toEqual(listening);
        if (screenshots)
          await page.screenshot({
            path: join(
              screenshots,
              `fullscreen-speaking-${size.width}x${size.height}-${scheme}.png`,
            ),
          });

        await full(page).getByRole('button', { name: 'Mute microphone', exact: true }).click();
        await full(page).getByRole('button', { name: 'Unmute microphone', exact: true }).waitFor();
        expect(await positions(page)).toEqual(listening);
        await full(page).getByRole('button', { name: 'Unmute microphone', exact: true }).click();

        if (size.width < 700) {
          // Landscape: status on one side, the keys in a two by two block on the other.
          const landscape = { width: 844, height: 390 };
          await page.setViewportSize(landscape);
          await page.waitForFunction(
            () =>
              document
                .querySelector('section[aria-label="Full screen call"]')!
                .getBoundingClientRect().height <= window.innerHeight,
          );
          const wide = await positions(page);
          expectLargeKeysInReach(wide, landscape);
          const back = (await full(page)
            .getByRole('button', { name: 'Back to conversation' })
            .boundingBox())!;
          expectInside(back, landscape);
          for (const name of keys) expect(overlaps(wide[name]!, back)).toBe(false);
          const statusBox = (await full(page).getByRole('status').boundingBox())!;
          for (const name of keys)
            expect(statusBox.x + statusBox.width).toBeLessThanOrEqual(wide[name]!.x);
          if (screenshots)
            await page.screenshot({
              path: join(screenshots, `fullscreen-844x390-${scheme}.png`),
            });
          await page.setViewportSize(size);
        }

        // Escape goes back like the button, and the call goes on.
        await page.keyboard.press('Escape');
        await full(page).waitFor({ state: 'detached' });
        await header(page).getByRole('button', { name: 'Full screen call' }).click();
        await full(page).waitFor();

        // Back to the history: the call goes on and nothing reconnects.
        await full(page).getByRole('button', { name: 'Back to conversation' }).click();
        await full(page).waitFor({ state: 'detached' });
        await dock(page).getByRole('button', { name: 'End call', exact: true }).waitFor();
        expect(await header(page).getByLabel('Call duration').count()).toBe(1);
        expect(await opened()).toBe(1);
        const entry = header(page).getByRole('button', { name: 'Full screen call' });
        await page.waitForFunction(
          () => document.activeElement?.getAttribute('aria-label') === 'Full screen call',
        );
        await entry.click();
        await full(page).waitFor();
        expect(await opened()).toBe(1);

        // End from the full screen call: the page closes and the conversation can resume.
        await full(page).getByRole('button', { name: 'End call', exact: true }).click();
        await full(page).waitFor({ state: 'detached' });
        await page.getByRole('button', { name: 'Resume conversation', exact: true }).waitFor();
        expect(await header(page).getByRole('button', { name: 'Full screen call' }).count()).toBe(
          0,
        );
      } finally {
        await browser.close();
        runtime.close();
        rmSync(cwd, { force: true, recursive: true });
      }
    }, 60_000);
  }
