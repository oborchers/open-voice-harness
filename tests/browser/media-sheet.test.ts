import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, Locator, Page } from 'playwright';
import { chromium, webkit } from './engines';
import { toneWav } from '../fixtures/media';
import { liveKey } from './artifact-fixture';
import { fileFixture, reachable } from './file-fixture';
import { localMediaPeer } from './rtc-peer';

const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const layouts = [
  { device: 'phone', width: 390, height: 844, scheme: 'light' },
  { device: 'phone', width: 390, height: 844, scheme: 'dark' },
  { device: 'desktop', width: 1440, height: 900, scheme: 'light' },
  { device: 'desktop', width: 1440, height: 900, scheme: 'dark' },
] as const;
type Layout = (typeof layouts)[number];

async function visit(browser: Browser, url: string, { width, height, scheme }: Layout) {
  const page = await browser.newPage({
    viewport: { width, height },
    reducedMotion: 'reduce',
    colorScheme: scheme,
    ...(width < 600 ? { hasTouch: true, deviceScaleFactor: 2 } : {}),
  });
  await localMediaPeer(page);
  await page.addInitScript(() => {
    MediaDevices.prototype.getUserMedia = () =>
      Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
  });
  await page.goto(url);
  return page;
}

/**
 * A short WebM video that Chromium records, so the repository holds no binary file. WebKit on
 * Linux cannot record, so it plays this one too.
 */
async function recordVideo() {
  const recorder = await chromium.launch();
  const page = await recorder.newPage();
  const data = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 180;
    const pen = canvas.getContext('2d')!;
    const recorder = new MediaRecorder(canvas.captureStream(20), { mimeType: 'video/webm' });
    const parts: Blob[] = [];
    recorder.ondataavailable = ({ data }) => parts.push(data);
    const stopped = new Promise((resolve) => (recorder.onstop = resolve));
    recorder.start();
    for (let frame = 0; frame < 20; frame++) {
      pen.fillStyle = '#245c43';
      pen.fillRect(0, 0, 320, 180);
      pen.fillStyle = '#f2e9d8';
      pen.fillRect(20 + frame * 12, 70, 40, 40);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    recorder.stop();
    await stopped;
    const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  });
  await recorder.close();
  return new Uint8Array(Buffer.from(data, 'base64'));
}

const state = (player: Locator) =>
  player.evaluate((node) => {
    const { paused, currentTime, duration } = node as HTMLMediaElement;
    return { paused, currentTime, duration };
  });
const play = (player: Locator) => player.evaluate((node) => (node as HTMLMediaElement).play());
async function until(ready: () => Promise<boolean>) {
  while (!(await ready())) await Bun.sleep(20);
}

async function openList(page: Page, phone: boolean) {
  if (!phone) return page.getByRole('button', { name: /^Texts and files/ }).click();
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: /^Texts and files/ }).click();
}

async function playsOutsideACall(page: Page, layout: Layout, shot: Shot) {
  const phone = layout.device === 'phone';
  await openList(page, phone);
  const files = page.getByRole('list', { name: 'Conversation files' });
  await shot('list');
  await files.getByRole('button', { name: /^memo\.wav/ }).click();
  const memo = page.getByRole('region', { name: 'Voice memo' });
  const audio = memo.locator('audio');
  await until(async () => (await state(audio).catch(() => undefined))?.duration === 20);
  // Nothing starts by itself.
  expect(await state(audio)).toMatchObject({ paused: true, currentTime: 0 });
  await play(audio);
  await until(async () => (await state(audio)).currentTime > 0.1);
  await shot('audio-playing');
  return { memo, audio };
}

async function lockedInCall(
  page: Page,
  { memo, audio }: { memo: Locator; audio: Locator },
  phone: boolean,
  shot: Shot,
) {
  // On a phone the sheet covers the way to start a call, so the file closes for it and reopens.
  if (phone) await memo.getByRole('button', { name: 'Close file' }).click();
  // A call that starts stops what plays.
  await page.getByRole('button', { name: 'Start call' }).click();
  await page.getByRole('button', { name: 'Mute microphone' }).waitFor();
  if (phone) {
    await openList(page, phone);
    const files = page.getByRole('list', { name: 'Conversation files' });
    await files.getByRole('button', { name: /^memo\.wav/ }).click();
    await until(async () => (await state(audio).catch(() => undefined))?.duration === 20);
  }
  await until(async () => (await state(audio)).paused);
  await memo.getByText('You can play this after the call.').waitFor();
  expect(await reachable(audio)).toBe(false);
  // A media key gets past the locked controls and is stopped at once.
  await play(audio).catch(() => undefined);
  await until(async () => (await state(audio)).paused);
  const held = (await state(audio)).currentTime;
  if (!phone) expect(held).toBeGreaterThan(0.4);
  await shot('audio-in-call');
  // Playback is free right after hang-up and nothing starts by itself. Whether the hang-up sound
  // stays whole on an iPhone is a device check, see docs/iphone-call-test.md.
  await liveKey(page, 'End call').click();
  await memo.getByText('You can play this after the call.').waitFor({ state: 'detached' });
  const after = await state(audio);
  expect(after.paused).toBe(true);
  // WebKit reports a paused position to a few milliseconds only.
  expect(Math.abs(after.currentTime - held)).toBeLessThan(0.1);
  expect(await reachable(audio)).toBe(true);
  await play(audio);
  await until(async () => (await state(audio)).currentTime > held + 0.1);
}

type Shot = (name: string) => Promise<void>;

async function run(engine: typeof chromium, layout: Layout) {
  const home = mkdtempSync(join(tmpdir(), 'ovh-media-sheet-'));
  const { runtime, send } = fileFixture(home);
  const browser = await engine.launch();
  try {
    const page = await visit(browser, runtime.url, layout);
    const failures: string[] = [];
    page.on('pageerror', (error) => failures.push(error.message));
    const shot: Shot = async (name) => {
      const file = `${name}-${layout.width}-${layout.scheme}-${engine.name()}.png`;
      if (screenshots) await page.screenshot({ path: join(screenshots, file) });
    };
    const { conversationId } = runtime.store.session(runtime.messages.ports.sessionId);
    await page.goto(`${runtime.url}c/${conversationId}`);
    await page.getByRole('button', { name: 'Start call' }).waitFor();
    const video = await recordVideo();
    await send('Voice memo', 'memo.wav', 'audio/wav', toneWav(20));
    await send('Gate camera', 'gate.webm', 'video/webm', video);
    await send('Broken take', 'broken.mp3', 'audio/mpeg', new TextEncoder().encode('not audio'));

    const { memo, audio } = await playsOutsideACall(page, layout, shot);
    // Only one file plays: stepping to another one ends the first.
    const first = await audio.elementHandle();
    await memo.getByRole('button', { name: 'Previous item' }).click();
    const gate = page.getByRole('region', { name: 'Gate camera' });
    const film = gate.locator('video');
    await film.waitFor();
    expect(await page.locator('audio[src^="blob:"]').count()).toBe(0);
    await until(() => first.evaluate((node) => (node as HTMLMediaElement).paused));
    await until(
      async () => (await film.evaluate((node) => (node as HTMLVideoElement).videoWidth)) > 0,
    );
    expect((await state(film)).paused).toBe(true);
    await play(film);
    await until(async () => (await state(film)).currentTime > 0.1);
    const frame = (await film.boundingBox())!;
    const sheet = (await gate.boundingBox())!;
    expect(frame.height).toBeLessThan(sheet.height);
    await shot('video');

    await gate.getByRole('button', { name: 'Previous item' }).click();
    const broken = page.getByRole('region', { name: 'Broken take' });
    await broken.getByText('This browser can’t play the file.').waitFor();
    expect(
      await broken.getByRole('link', { name: 'Download', exact: true }).getAttribute('download'),
    ).toBe('broken.mp3');
    await shot('broken');

    await broken.getByRole('button', { name: 'Next item' }).click();
    await gate.getByRole('button', { name: 'Next item' }).click();
    await until(async () => (await state(audio).catch(() => undefined))?.duration === 20);
    await play(audio);
    await until(async () => (await state(audio)).currentTime > 0.5);
    await lockedInCall(page, { memo, audio }, layout.device === 'phone', shot);
    expect(failures).toEqual([]);
  } finally {
    await browser.close();
    runtime.close();
    rmSync(home, { recursive: true, force: true });
  }
}

for (const engine of [chromium, webkit])
  for (const layout of layouts)
    test(`audio and video play on ${layout.device}, ${layout.scheme}, in ${engine.name()}, but not in a call`, async () => {
      await run(engine, layout);
    }, 60_000);
