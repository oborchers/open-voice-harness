import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LiveSocketFactory } from '@ovh/core/contracts';
import { chromium, type Page } from 'playwright';
import { startTestRuntime } from '../fixtures/runtime';
import { localMediaPeer } from './rtc-peer';

const config = `config_version=1
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="fake"
[profile.dispatcher]
adapter="openai"
model="text-route-2026"
api_key="env:OPENAI_API_KEY"
`;
const screenshots = process.env['OVH_SCREENSHOT_DIR'];

/** A provider that accepts every session, so a call can start without a network. */
const providers: LiveSocketFactory = {
  open(events) {
    queueMicrotask(() => events.open());
    return {
      send(raw) {
        const frame = JSON.parse(raw) as { type?: string; setup?: object };
        if (frame.type === 'session.start')
          queueMicrotask(() =>
            events.message(JSON.stringify({ type: 'session.started', session: {} })),
          );
        if (frame.setup)
          queueMicrotask(() => events.message(JSON.stringify({ setupComplete: {} })));
        return true;
      },
      close: () => events.closed(),
    };
  },
};

/** A microphone without hardware, and a record of every audio context the page creates. */
function simulatedAudio() {
  const contexts: AudioContext[] = [];
  const Original = window.AudioContext;
  window.AudioContext = class extends Original {
    constructor(options?: AudioContextOptions) {
      super(options);
      contexts.push(this);
    }
    // While an iPhone does not let playback begin, resume() stays open.
    override resume(): Promise<void> {
      if ((window as unknown as { testHeld?: boolean }).testHeld) return new Promise(() => {});
      return super.resume();
    }
  };
  Object.assign(window, { testContexts: contexts });
  navigator.mediaDevices.getUserMedia = () =>
    Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
}

const sizes = [
  { width: 390, height: 844 },
  { width: 390, height: 420 },
  { width: 844, height: 390 },
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
];

const dock = (page: Page) => page.getByRole('region', { name: 'Current call' });
const keyNames = ['Mute microphone', 'Turn sound off', 'Interrupt', 'End call'];
const rect = async (locator: ReturnType<Page['locator']>) => (await locator.boundingBox())!;
const disc = (page: Page, name: string) =>
  dock(page).getByRole('button', { name, exact: true }).locator('.call-dock-disc');

/** The part of the history the reader can see, not the scrollable height behind it. */
const visibleHistory = (page: Page) =>
  page.locator('.fade-top').evaluate((node) => {
    const box = node.getBoundingClientRect();
    return Math.min(box.bottom, innerHeight) - Math.max(box.top, 0);
  });

/** Leaving sends a finish that still waits. Closing an automated page tells it nothing. */
async function leave(page: Page) {
  await page.goto('about:blank');
  await page.close();
}

async function start(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Start call', exact: true }).click();
  // The call is live once the microphone key is active.
  await page.waitForFunction(() =>
    [...document.querySelectorAll('button')].some(
      (node) => node.getAttribute('aria-label') === 'Mute microphone' && !node.disabled,
    ),
  );
}

test('a locally ended call is not a remote call when server status fails', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-dock-ended-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), config);
  const runtime = startTestRuntime(
    { home, cwd, port: 0 },
    { liveSockets: providers, liveModelGet: () => Promise.resolve({ data: [] }) },
  );
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      baseURL: runtime.url,
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    await localMediaPeer(page);
    page.setDefaultTimeout(7500);
    await page.addInitScript(simulatedAudio);
    await start(page);
    // Wait for a successful read of the actual call, not just the local audio handshake.
    await page.getByLabel('Call duration').waitFor();
    let failedReads = 0;
    const statusGate = Promise.withResolvers<void>();
    await page.route('**/v1/call', async (route) => {
      await statusGate.promise;
      failedReads++;
      return route.abort();
    });
    const requested = page.waitForRequest('**/v1/call');
    await dock(page).getByRole('button', { name: 'End call', exact: true }).click();
    await requested;
    const ended = page.getByRole('region', { name: 'Local call ended' });
    // An ordinary pending confirmation must not flash a network-failure warning.
    expect(await ended.count()).toBe(0);
    statusGate.resolve();
    await ended.getByText('Call ended in this browser. Server status unavailable.').waitFor();
    expect(failedReads).toBeGreaterThan(0);
    expect(await dock(page).count()).toBe(0);
    expect(await page.getByText('Elsewhere', { exact: true }).count()).toBe(0);
    for (const viewport of [
      { width: 390, height: 844 },
      { width: 1440, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      const retry = await rect(ended.getByRole('button', { name: 'Try again', exact: true }));
      expect(retry.x).toBeGreaterThanOrEqual(0);
      expect(retry.x + retry.width).toBeLessThanOrEqual(viewport.width);
    }
    await page.getByRole('button', { name: 'Start call', exact: true }).waitFor();
    const beforeRetry = failedReads;
    const retried = page.waitForEvent('requestfailed', {
      predicate: (request) => new URL(request.url()).pathname === '/v1/call',
    });
    await ended.getByRole('button', { name: 'Try again', exact: true }).click();
    await retried;
    expect(failedReads).toBeGreaterThan(beforeRetry);
    await page.unroute('**/v1/call');
    await ended.getByRole('button', { name: 'Try again', exact: true }).click();
    await ended.waitFor({ state: 'detached' });
    expect(await dock(page).count()).toBe(0);
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 30_000);

test('the call dock keeps its keys, the history and the field in reach at every size', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-dock-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), config);
  const runtime = startTestRuntime(
    { home, cwd, port: 0 },
    { liveSockets: providers, liveModelGet: () => Promise.resolve({ data: [] }) },
  );
  const browser = await chromium.launch();
  try {
    for (const size of sizes) {
      const tag = `${size.width}x${size.height}`;
      // The keyboard shrinks the visible area after the page has opened.
      const page = await browser.newPage({
        baseURL: runtime.url,
        viewport: { width: size.width, height: size.height === 420 ? 844 : size.height },
      });
      await localMediaPeer(page);
      page.setDefaultTimeout(7500);
      await page.addInitScript(simulatedAudio);
      await start(page);
      if (size.height === 420) await page.setViewportSize(size);
      const field = page.getByRole('textbox', { name: 'Message' });
      const phone = size.width < 700;
      const keyboard = phone && size.height < 520;
      const landscape = size.width >= 560 && size.height <= 480;
      for (const name of keyNames) {
        const key = await rect(dock(page).getByRole('button', { name, exact: true }));
        expect(key.height).toBeGreaterThanOrEqual(44);
        expect(key.width).toBeGreaterThanOrEqual(44);
      }
      if (!keyboard && !landscape && phone) {
        for (const name of keyNames)
          expect((await rect(disc(page, name))).height).toBeGreaterThanOrEqual(60);
        for (const word of ['Mute', 'Sound', 'Interrupt', 'End'])
          expect(await dock(page).getByText(word, { exact: true }).isVisible()).toBe(true);
      }
      expect(await visibleHistory(page)).toBeGreaterThanOrEqual(200);
      if (screenshots) await page.screenshot({ path: join(screenshots, `dock-call-${tag}.png`) });
      await field.fill('A long draft that fills the field and keeps it focused. '.repeat(6));
      await field.focus();
      // A long draft may take four lines of the short screen; the history keeps at least this.
      expect(await visibleHistory(page)).toBeGreaterThanOrEqual(keyboard ? 150 : 200);
      const bar = await rect(dock(page));
      const frame = await rect(
        field.locator('xpath=ancestor::div[contains(@class,"rounded-")][1]'),
      );
      if (keyboard) expect(bar.height).toBeLessThanOrEqual(60);
      if (landscape) {
        const end = await rect(dock(page).getByRole('button', { name: 'End call', exact: true }));
        expect(end.x).toBeGreaterThanOrEqual(frame.x + frame.width);
        expect(end.x + end.width).toBeLessThanOrEqual(size.width);
      }
      if (screenshots) await page.screenshot({ path: join(screenshots, `dock-${tag}.png`) });
      await dock(page).getByRole('button', { name: 'End call', exact: true }).click();
      // The draft keeps the field's one action as Send; the phone key returns when it is empty.
      await field.fill('');
      await page.getByRole('button', { name: 'Start call', exact: true }).waitFor();
      await leave(page);
    }
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 60_000);

test('a narrow reading column keeps the round keys even in a wide window', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-dock-narrow-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), config);
  const runtime = startTestRuntime(
    { home, cwd, port: 0 },
    { liveSockets: providers, liveModelGet: () => Promise.resolve({ data: [] }) },
  );
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      baseURL: runtime.url,
      viewport: { width: 1000, height: 800 },
    });
    await localMediaPeer(page);
    page.setDefaultTimeout(7500);
    await page.addInitScript(simulatedAudio);
    await start(page);
    // The keys are round in every window width, and the bar sits above the field.
    for (const name of keyNames)
      expect((await rect(disc(page, name))).height).toBeGreaterThanOrEqual(60);
    const above = await rect(page.locator('.composer').last());
    const bar = await rect(dock(page));
    expect(bar.y + bar.height).toBeLessThanOrEqual(above.y + 1);
    // The task list takes the room that the pill needs.
    await page.getByRole('button', { name: /^Tasks/ }).click();
    await page.getByRole('complementary', { name: 'Tasks' }).waitFor();
    const narrow = await rect(dock(page).locator('.call-dock-inner'));
    expect(narrow.width).toBeLessThan(640);
    for (const name of keyNames)
      expect((await rect(disc(page, name))).height).toBeGreaterThanOrEqual(60);
    const column = await rect(page.locator('.composer').last());
    expect(narrow.x + narrow.width).toBeLessThanOrEqual(column.x + column.width + 40);
    await dock(page).getByRole('button', { name: 'End call', exact: true }).click();
    await page.getByRole('button', { name: 'Start call', exact: true }).waitFor();
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 60_000);

test('the sound key turns the output off and on and leaves the microphone alone', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-dock-soundoff-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), config);
  const runtime = startTestRuntime(
    { home, cwd, port: 0 },
    { liveSockets: providers, liveModelGet: () => Promise.resolve({ data: [] }) },
  );
  const browser = await chromium.launch();
  try {
    for (const size of [
      { width: 390, height: 844 },
      { width: 1440, height: 900 },
    ]) {
      const page = await browser.newPage({ baseURL: runtime.url, viewport: size });
      await localMediaPeer(page);
      page.setDefaultTimeout(7500);
      await page.addInitScript(simulatedAudio);
      // Record what the page sends to the server, to see that the sound key reaches it.
      await page.addInitScript(() => {
        const sent: string[] = [];
        Object.assign(window, { sentControls: sent });
        const send = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'send')!.value as (
          this: WebSocket,
          data: string,
        ) => void;
        WebSocket.prototype.send = function (data: string) {
          if (typeof data === 'string') sent.push(data);
          return send.call(this, data);
        };
      });
      await start(page);
      const sounds = () =>
        page.evaluate(() =>
          (window as unknown as { sentControls: string[] }).sentControls
            .map((raw) => JSON.parse(raw) as { type: string; off?: boolean })
            .filter((control) => control.type === 'sound')
            .map((control) => control.off),
        );
      expect(await sounds()).toEqual([]);
      const tag = `${size.width}x${size.height}`;
      const off = dock(page).getByRole('button', { name: 'Turn sound off', exact: true });
      expect(await off.getAttribute('aria-pressed')).toBe('false');
      expect(await dock(page).getByRole('button', { name: 'Resume audio' }).count()).toBe(0);
      if (screenshots)
        await page.screenshot({ path: join(screenshots, `dock-sound-on-${tag}.png`) });
      await off.click();
      const on = dock(page).getByRole('button', { name: 'Turn sound on', exact: true });
      expect(await on.getAttribute('aria-pressed')).toBe('true');
      await dock(page).getByRole('status').getByText('Sound off').waitFor();
      expect(await sounds()).toEqual([true]);
      const mic = dock(page).getByRole('button', { name: 'Mute microphone', exact: true });
      expect(await mic.getAttribute('aria-pressed')).toBe('false');
      expect(await dock(page).getByRole('button', { name: 'Resume audio' }).count()).toBe(0);
      expect(
        await page.evaluate(() =>
          (window as unknown as { testContexts: AudioContext[] }).testContexts.map((c) => c.state),
        ),
      ).not.toContain('suspended');
      if (screenshots)
        await page.screenshot({ path: join(screenshots, `dock-sound-off-${tag}.png`) });
      const place = await on.boundingBox();
      await mic.click();
      await dock(page).getByRole('status').getByText('Microphone muted').waitFor();
      await dock(page).getByText('Sound off').first().waitFor();
      // The keys show it, so no line is drawn and nothing moves.
      expect(await dock(page).locator('.call-dock-status').count()).toBe(0);
      expect(await on.boundingBox()).toEqual(place);
      if (screenshots)
        await page.screenshot({ path: join(screenshots, `dock-sound-off-muted-${tag}.png`) });
      await dock(page).getByRole('button', { name: 'Unmute microphone', exact: true }).click();
      expect(await on.getAttribute('aria-pressed')).toBe('true');
      await on.click();
      await dock(page).getByRole('button', { name: 'Turn sound off', exact: true }).waitFor();
      expect(await sounds()).toEqual([true, false]);
      await dock(page).getByRole('button', { name: 'End call', exact: true }).click();
      await page.getByRole('button', { name: 'Start call', exact: true }).waitFor();
      await leave(page);
    }
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 60_000);

test('Resume audio is its own key and leaves the sound state and the microphone alone', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-dock-sound-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), config);
  const runtime = startTestRuntime(
    { home, cwd, port: 0 },
    { liveSockets: providers, liveModelGet: () => Promise.resolve({ data: [] }) },
  );
  const browser = await chromium.launch();
  try {
    // Only the iPhone path watches for paused audio.
    const page = await browser.newPage({
      baseURL: runtime.url,
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
    });
    await localMediaPeer(page);
    page.setDefaultTimeout(7500);
    await page.addInitScript(simulatedAudio);
    await start(page);
    const sound = dock(page).getByRole('button', { name: 'Turn sound off', exact: true });
    expect(await sound.isDisabled()).toBe(false);
    expect(await sound.getAttribute('aria-pressed')).toBe('false');
    await dock(page).getByRole('button', { name: 'Mute microphone' }).click();
    const muted = dock(page).getByRole('button', { name: 'Unmute microphone' });
    expect(await muted.getAttribute('aria-pressed')).toBe('true');
    await page.evaluate(() => {
      const phone = window as unknown as { testContexts: AudioContext[]; testHeld: boolean };
      phone.testHeld = true;
      return Promise.all(phone.testContexts.map((context) => context.suspend()));
    });
    const resume = dock(page).getByRole('button', { name: 'Resume audio', exact: true });
    // Nothing refused, so the call waits ten seconds before it asks for a tap.
    await resume.waitFor({ timeout: 15_000 });
    await dock(page).getByText('Audio paused. Tap to resume your call.').waitFor();
    await page.waitForTimeout(400);
    if (screenshots)
      await page.screenshot({ path: join(screenshots, 'dock-sound-paused-390x844.png') });
    // Five keys (microphone, sound, resume, more, end) still fit the narrowest phone, side by side.
    await page.setViewportSize({ width: 320, height: 568 });
    const keys = await dock(page)
      .getByRole('group', { name: 'Call controls' })
      .getByRole('button')
      .all();
    expect(keys).toHaveLength(5);
    const boxes = [];
    for (const key of keys) boxes.push(await rect(key));
    boxes.sort((a, b) => a.x - b.x);
    expect(boxes[0]!.x).toBeGreaterThanOrEqual(0);
    expect(boxes.at(-1)!.x + boxes.at(-1)!.width).toBeLessThanOrEqual(320);
    for (let i = 1; i < boxes.length; i++)
      expect(boxes[i]!.x).toBeGreaterThanOrEqual(boxes[i - 1]!.x + boxes[i - 1]!.width);
    if (screenshots)
      await page.screenshot({ path: join(screenshots, 'dock-sound-paused-320x568.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => void Object.assign(window, { testHeld: false }));
    await resume.click();
    await resume.waitFor({ state: 'detached' });
    expect(
      await dock(page)
        .getByRole('button', { name: 'Unmute microphone' })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    expect(await sound.isDisabled()).toBe(false);
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 60_000);
