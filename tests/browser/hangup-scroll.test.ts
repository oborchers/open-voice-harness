import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conversationId } from '@ovh/core';
import type { BrowserType, Page } from 'playwright';
import { chromium, webkit } from './engines';
import { startTestRuntime } from '../fixtures/runtime';
import { provider } from '../integration/live-tool-helper';
import { localMediaPeer } from './rtc-peer';

const config = `config_version=1
[profile]
prompt = "Hang-up scroll fixture"
[profile.live]
adapter = "gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
voice = "nuri"
responsesModel = "gpt-6-luna"
[profile.summary]
enabled = false
`;
const screenshots = process.env['OVH_SCREENSHOT_DIR'];
const ends = ['key', 'voice', 'other device'] as const;

const area = (page: Page) => page.locator('.fade-top');
const scrollTop = (page: Page) => area(page).evaluate((element) => element.scrollTop);
const named = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

const settleFrames = (page: Page) =>
  page.evaluate(async () => {
    for (let frame = 0; frame < 4; frame++)
      await new Promise((done) => requestAnimationFrame(done));
  });

async function atEnd(page: Page) {
  await page.waitForFunction(() => {
    const shown = document.querySelector('.fade-top')!;
    return (
      shown.scrollHeight > shown.clientHeight &&
      shown.scrollHeight - shown.scrollTop - shown.clientHeight <= 1
    );
  });
}

/** The reader turns a wheel and moves up. A phone engine has no wheel, so the event is made. */
async function readEarlier(page: Page) {
  await area(page).evaluate((element) => {
    element.dispatchEvent(new WheelEvent('wheel', { deltaY: -600, bubbles: true }));
    element.scrollTop -= 1500;
  });
  await named(page, 'Jump to latest').waitFor();
}

async function endCall(page: Page, how: (typeof ends)[number], hangUp: () => void) {
  if (how === 'key') return named(page, 'End call').tap();
  if (how === 'voice') return hangUp();
  await page.evaluate(async () => {
    const { call } = (await (await fetch('/v1/call')).json()) as { call: { id: string } };
    const ended = await fetch(`/v1/call/${call.id}/end`, { method: 'POST' });
    if (!ended.ok) throw new Error(`End call failed: ${ended.status}`);
  });
}

async function check(engine: BrowserType) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-browser-hangup-')));
  writeFileSync(join(cwd, 'config.toml'), config);
  const live = provider();
  const runtime = startTestRuntime({ home: cwd, cwd, port: 0 }, { liveSockets: live.factory });
  const id = runtime.store.conversations.selected(cwd)!;
  let turns = 0;
  const say = () => {
    const turn = ++turns;
    const role = turn % 2 ? 'user' : 'assistant';
    runtime.store.transcript(id, {
      role,
      origin: 'voice',
      hearing: role === 'user' ? 'received' : 'played',
      responseId: `turn-${turn}`,
      text: `Turn ${turn}. ${'A line that fills the transcript. '.repeat(3)}`,
    });
    return page.getByRole('log').getByText(`Turn ${turn}.`).waitFor();
  };
  const browser = await engine.launch();
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    page.setDefaultTimeout(7500);
    await localMediaPeer(page);
    await page.addInitScript(() => {
      // WebKit drops a property set on `navigator.mediaDevices` itself.
      MediaDevices.prototype.getUserMedia = () =>
        Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
    });
    await page.goto(new URL(`/c/${conversationId(id)}`, runtime.url).href);
    for (let turn = 0; turn < 30; turn++) await say();
    for (const how of ends) {
      await named(page, 'Start call').tap();
      await page.getByText('Listening', { exact: true }).waitFor();
      await say();
      await atEnd(page);
      await readEarlier(page);
      await endCall(page, how, () =>
        live.call(`hang-up-${turns}`, 'call_control', { action: 'hang_up' }),
      );
      await named(page, 'End call').waitFor({ state: 'detached' });
      if (screenshots) {
        mkdirSync(screenshots, { recursive: true });
        await page.waitForTimeout(500);
        const name = `${engine.name()}-390x844-${how.replace(' ', '-')}.png`;
        await page.screenshot({ path: join(screenshots, name) });
      }
      await atEnd(page);
      expect(
        await page.getByText('The call ended.', { exact: true }).locator('visible=true').count(),
      ).toBe(0);
      // Content that arrives after the end is followed.
      await say();
      await atEnd(page);
      // The reader is free to move up again.
      await readEarlier(page);
      const reading = await scrollTop(page);
      await say();
      await settleFrames(page);
      expect(await scrollTop(page)).toBe(reading);
      await named(page, 'Jump to latest').tap();
      await atEnd(page);
    }
  } finally {
    await browser.close();
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}

for (const engine of [chromium, webkit])
  test(
    `after a hang-up the history stands at its end in ${engine.name()}`,
    () => check(engine),
    60_000,
  );
