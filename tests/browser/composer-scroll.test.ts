import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LiveSocketFactory } from '@ovh/core/contracts';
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
`;
const lines = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of invented sample text`).join('\n');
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
        if (frame.setup) queueMicrotask(() => events.message(JSON.stringify({ setupComplete: {} })));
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
  const session = await page.context().newCDPSession(page);
  const box = (await page.getByRole('textbox', { name: 'Message' }).boundingBox())!;
  await session.send('Input.synthesizeScrollGesture', {
    x: box.x + box.width / 2,
    y: box.y + Math.min(box.height / 2, 60),
    yDistance: distance,
    gestureSourceType: 'touch',
  });
  await page.waitForTimeout(250);
}

async function expectUsable(page: Page, size: { height: number }) {
  const field = page.getByRole('textbox', { name: 'Message' });
  const box = (await field.boundingBox())!;
  const send = (await page.getByRole('button', { name: 'Send', exact: true }).boundingBox())!;
  const head = (await page.getByRole('banner').first().boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(head.y);
  expect(send.y + send.height).toBeLessThanOrEqual(size.height);
  expect(send.y).toBeGreaterThan(box.y + box.height - 1);
  // The field is at most 40% of the visible height: about seven lines on the short screen.
  expect(box.height).toBeLessThanOrEqual(size.height * 0.4 + 1);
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
      await field.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(2, 5));
      await field.evaluate((node: HTMLTextAreaElement) => {
        node.focus();
      });
      await page.keyboard.press('End');
      await page.keyboard.press('Shift+Enter');
      expect(await field.evaluate((node: HTMLTextAreaElement) => node.value)).toBe('One line\n');
      expect(await field.evaluate((node) => node === document.activeElement)).toBe(true);
      expect(await handle!.evaluate((node) => node.isConnected)).toBe(true);
      const wide = (await field.boundingBox())!;
      expect(wide.width).toBeGreaterThan(oneLine.width + 60);

      await field.fill(lines);
      await field.evaluate((node: HTMLTextAreaElement) => {
        node.scrollTop = node.scrollHeight;
      });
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
      await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
      await page.getByText('Listening', { exact: true }).waitFor();
      await field.fill(lines);
      await expectUsable(page, size);
      const call = await scrolls(page);
      await swipe(page, 90);
      const after = await scrolls(page);
      expect(after.field).toBeLessThan(call.field);
      expect(after.parents).toEqual(call.parents);
      await context.close();
    }
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 90_000);
