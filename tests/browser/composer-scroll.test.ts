import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LiveSocketFactory } from '@ovh/core/contracts';
import type { Page } from 'playwright';
import { chromium } from './engines';
import { startTestRuntime } from '../fixtures/runtime';
import { touchDrag } from './touch-drag';
import { localMediaPeer } from './rtc-peer';

const config = `config_version=1
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="fake"
`;
const lines = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of invented sample text`).join(
  '\n',
);
const sizes = [
  { width: 390, height: 844 },
  { width: 390, height: 420 },
];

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

function simulatedMicrophone() {
  navigator.mediaDevices.getUserMedia = () => {
    const context = new AudioContext();
    return Promise.resolve(context.createMediaStreamDestination().stream);
  };
}

/** The scroll position of the field and of every scrolling ancestor. */
function scrolls(page: Page) {
  return page.evaluate(() => {
    const field = document.querySelector('textarea')!;
    const parents: number[] = [];
    for (let node = field.parentElement; node; node = node.parentElement)
      parents.push(node.scrollTop);
    return { field: field.scrollTop, parents, window: scrollY };
  });
}

async function swipe(page: Page, distance: number) {
  const box = (await page.getByRole('textbox', { name: 'Message' }).boundingBox())!;
  // The finger starts where the drag has room inside the field.
  const y = box.y + box.height * (distance > 0 ? 0.25 : 0.75);
  await touchDrag(page, box.x + box.width / 2, y, distance);
}

async function expectUsable(page: Page, size: { height: number }) {
  const field = page.getByRole('textbox', { name: 'Message' });
  const box = (await field.boundingBox())!;
  const send = (await page.getByRole('button', { name: 'Send', exact: true }).boundingBox())!;
  const head = (await page.locator('header').first().boundingBox())!;
  expect(head.y).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(head.y + head.height - 1);
  expect(send.y + send.height).toBeLessThanOrEqual(size.height);
  expect(send.y).toBeGreaterThan(box.y + box.height - 1);
  // The field is at most 38% of the visible height: about seven lines on the short screen.
  expect(box.height).toBeLessThanOrEqual(size.height * 0.38 + 1);
}

test('long text scrolls inside the field by touch, the page stays, keys stay reachable', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-composer-scroll-'));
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
      const context = await browser.newContext({
        baseURL: runtime.url,
        viewport: size,
        hasTouch: true,
        isMobile: true,
      });
      await localMediaPeer(context);
      const page = await context.newPage();
      page.setDefaultTimeout(7500);
      await page.addInitScript(simulatedMicrophone);
      await page.goto('/');
      const field = page.getByRole('textbox', { name: 'Message' });
      await field.fill('Hi');
      const handle = await field.elementHandle();
      const oneLine = (await field.boundingBox())!;
      const send = (await page.getByRole('button', { name: 'Send', exact: true }).boundingBox())!;
      expect(send.y).toBeLessThan(oneLine.y + oneLine.height);

      // One line becomes many: the same element, the same selection, the keys move below.
      await field.fill('One line');
      await field.evaluate((node: HTMLTextAreaElement) => {
        node.focus();
        node.setSelectionRange(8, 8);
      });
      await page.keyboard.press('Shift+Enter');
      expect(await field.evaluate((node: HTMLTextAreaElement) => node.value)).toBe('One line\n');
      expect(await field.evaluate((node: HTMLTextAreaElement) => node.selectionStart)).toBe(9);
      expect(await field.evaluate((node) => node === document.activeElement)).toBe(true);
      expect(await handle.evaluate((node) => node.isConnected)).toBe(true);
      const wide = (await field.boundingBox())!;
      expect(wide.width).toBeGreaterThan(oneLine.width + 60);

      await field.fill(lines);
      // The text arrived at its end, so the caret line must already be in view.
      await expectUsable(page, size);
      const caret = await field.evaluate((node: HTMLTextAreaElement) => ({
        top: node.scrollTop,
        max: node.scrollHeight - node.clientHeight,
      }));
      expect(caret.top).toBeGreaterThan(caret.max - 2);

      const end = await scrolls(page);
      await swipe(page, 90);
      const up = await scrolls(page);
      expect(up.field).toBeLessThan(end.field - 40);
      expect(up.parents).toEqual(end.parents);
      expect(up.window).toBe(end.window);
      await swipe(page, -60);
      const down = await scrolls(page);
      expect(down.field).toBeGreaterThan(up.field + 20);

      // The same holds in a call.
      await field.fill('');
      await page.getByRole('button', { name: 'Start call', exact: true }).click();
      await page.getByText('Listening', { exact: true }).waitFor();
      await field.fill(lines);
      await expectUsable(page, size);
      const call = await scrolls(page);
      await swipe(page, 90);
      const after = await scrolls(page);
      expect(after.field).toBeLessThan(call.field);
      expect(after.parents).toEqual(call.parents);
      await field.fill('');
      await page.getByRole('button', { name: 'End call', exact: true }).click();
      await page.getByRole('button', { name: 'Start call', exact: true }).waitFor();
      // The page shows the end at once. The server has to have it too before the page closes,
      // or the next page finds a call that is still held.
      await page.waitForFunction(async () => {
        const status = (await (await fetch('/v1/call')).json()) as { call?: unknown };
        return !status.call;
      });
      await context.close();
    }
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 90_000);

test('without a call the workspace follows the visible area while the keyboard is open', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-keyboard-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), config);
  const runtime = startTestRuntime(
    { home, cwd, port: 0 },
    { liveSockets: providers, liveModelGet: () => Promise.resolve({ data: [] }) },
  );
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({
      baseURL: runtime.url,
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });
    await localMediaPeer(context);
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    // Safari keeps the layout tall and moves the visible part, so the area is faked the same way.
    await page.addInitScript(() => {
      const fake = Object.assign(new EventTarget(), {
        height: 844,
        offsetTop: 0,
        scale: 1,
        width: 390,
      });
      Object.defineProperty(window, 'visualViewport', { configurable: true, value: fake });
    });
    await page.goto('/');
    const field = page.getByRole('textbox', { name: 'Message' });
    await field.fill(lines);
    const open = async (height: number, offsetTop: number) => {
      await page.evaluate(
        ([h, top]) => {
          const fake = window.visualViewport as unknown as EventTarget & {
            height: number;
            offsetTop: number;
          };
          fake.height = h!;
          fake.offsetTop = top!;
          fake.dispatchEvent(new Event('resize'));
        },
        [height, offsetTop],
      );
      await page.waitForTimeout(100);
    };
    await open(420, 120);
    const header = (await page.locator('header').first().boundingBox())!;
    // The head of the start page gives way instead of being cut off under the field.
    await page
      .getByRole('heading', { name: 'What can I do for you?' })
      .waitFor({ state: 'hidden' });
    const send = (await page.getByRole('button', { name: 'Send', exact: true }).boundingBox())!;
    expect(header.y).toBeGreaterThanOrEqual(120);
    expect(send.y + send.height).toBeLessThanOrEqual(540);
    await open(844, 0);
    await page.getByRole('heading', { name: 'What can I do for you?' }).waitFor();
    expect((await page.locator('header').first().boundingBox())!.y).toBe(0);
    await context.close();
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 60_000);

test('Clear text empties the field and keeps focus, Undo clear brings text and caret back', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-clear-'));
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
    });
    await localMediaPeer(page);
    page.setDefaultTimeout(7500);
    await page.goto('/');
    const field = page.getByRole('textbox', { name: 'Message' });
    await field.fill('Short');
    expect(await page.getByRole('button', { name: 'Clear text' }).count()).toBe(0);
    await field.fill(lines);
    const clear = page.getByRole('button', { name: 'Clear text' });
    const model = (await page.getByRole('button', { name: 'Model and reasoning' }).boundingBox())!;
    const box = (await clear.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x + box.width).toBeLessThanOrEqual(model.x + 1);
    expect(Math.abs(box.y - model.y)).toBeLessThan(2);
    await field.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(10, 25));
    await clear.click();
    expect(await field.inputValue()).toBe('');
    expect(await field.evaluate((node) => node === document.activeElement)).toBe(true);
    const undo = page.getByRole('button', { name: 'Undo clear' });
    const where = (await undo.boundingBox())!;
    expect(where.x + where.width).toBeLessThanOrEqual(model.x + 1);
    await undo.click();
    expect(await field.inputValue()).toBe(lines);
    expect(
      await field.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd]),
    ).toEqual([10, 25]);
    expect(await page.getByRole('button', { name: 'Undo clear' }).count()).toBe(0);
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 60_000);
