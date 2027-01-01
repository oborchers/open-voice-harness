import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LiveSocketFactory } from '@ovh/core/contracts';
import type { Locator, Page } from 'playwright';
import { chromium } from './engines';
import { startTestRuntime } from '../fixtures/runtime';
import { localMediaPeer } from './rtc-peer';
import { answersRead, askQuestions, finishBriefing, putBriefing } from './canvas-fixture';

const config = `config_version=1
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="fake"
`;
const screenshots = process.env['OVH_SCREENSHOT_DIR'];

/** A provider that accepts every session, so a call can start without a network. */
const providers: LiveSocketFactory = {
  open(events) {
    queueMicrotask(() => events.open());
    return {
      send(raw) {
        const frame = JSON.parse(raw) as { type?: string };
        if (frame.type === 'session.start')
          queueMicrotask(() =>
            events.message(JSON.stringify({ type: 'session.started', session: {} })),
          );
        return true;
      },
      close: () => events.closed(),
    };
  },
};

/** A microphone without hardware. */
function simulatedAudio() {
  navigator.mediaDevices.getUserMedia = () =>
    Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
}

/** The answers of the browser can be made to get lost on their way. */
async function connection(page: Page) {
  const network = { lost: false };
  await page.route(/\/v1\/decisions\/[^/]+\/answer$/, (route) =>
    network.lost ? route.abort() : route.continue(),
  );
  return network;
}

const rect = async (locator: Locator) => (await locator.boundingBox())!;
const row = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Questions' }).getByRole('button', { name });
const question = (page: Page) => page.getByRole('region', { name: 'Question' });
const key = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function withCanvas(run: (url: string, open: typeof openPage) => Promise<void>) {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-canvas-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), config);
  const runtime = startTestRuntime(
    { home, cwd, port: 0 },
    { liveSockets: providers, liveModelGet: () => Promise.resolve({ data: [] }) },
  );
  try {
    const response = await fetch(new URL('/v1/settings/canvas', runtime.url), {
      method: 'PUT',
      headers: { origin: new URL(runtime.url).origin, 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    expect(response.status).toBe(200);
    await askQuestions(runtime.url);
    await run(runtime.url, openPage);
  } finally {
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}

async function openPage(
  browser: Awaited<ReturnType<typeof chromium.launch>>,
  url: string,
  viewport: { width: number; height: number },
) {
  const phone = viewport.width < 700;
  const page = await browser.newPage({ baseURL: url, viewport, hasTouch: phone });
  page.setDefaultTimeout(7500);
  await localMediaPeer(page);
  await page.addInitScript(simulatedAudio);
  const network = await connection(page);
  await page.goto('/');
  await page.waitForURL('**/canvas');
  await row(page, 'Which floor tiles').waitFor();
  return { page, network };
}

const shot = async (page: Page, name: string) => {
  if (screenshots) await page.screenshot({ path: join(screenshots, `canvas-${name}.png`) });
};

test('on a phone the questions are answered with one thumb, also over a lost connection', async () => {
  await withCanvas(async (url, open) => {
    const browser = await chromium.launch();
    try {
      const { page, network } = await open(browser, url, { width: 390, height: 844 });
      for (const name of ['Which floor tiles', 'Send the invitation', 'Start page']) {
        const box = await rect(row(page, name));
        expect(box.height).toBeGreaterThanOrEqual(60);
        expect((await rect(row(page, name).locator('span').first())).x).toBe(16);
      }
      await shot(page, '390-list');

      await row(page, 'Which floor tiles').click();
      for (const name of [/^A Grey/, /^B White/]) {
        const option = await rect(question(page).getByRole('button', { name }).first());
        expect(option.height).toBeGreaterThanOrEqual(56);
      }
      await shot(page, '390-choice');

      network.lost = true;
      await question(page).getByRole('button', { name: 'A Grey In stock' }).click();
      await page.getByText('Not received yet').waitFor();
      await shot(page, '390-not-received');
      network.lost = false;
      await key(page, 'Try again').click();

      await page.getByRole('heading', { name: 'Send the invitation to the team?' }).waitFor();
      await page.getByText('Once your answer reaches the agent, there is no way back.').waitFor();
      await shot(page, '390-approval');
      await question(page).getByRole('button', { name: 'A Send it' }).click();
      await page.getByRole('heading', { name: 'Which headline goes' }).waitFor();
      await page.getByRole('region', { name: 'Two headlines' }).waitFor();
      await shot(page, '390-series');
      expect((await answersRead(url)).map(({ kind }) => kind)).toEqual(['answer', 'answer']);

      // The browser's Back closes the question and nothing else.
      await page.goBack();
      await row(page, 'Start page').waitFor();
      expect(await question(page).count()).toBe(0);
    } finally {
      await browser.close();
    }
  });
}, 60_000);

test('a sender puts a briefing down, the user sees it, and it is gone', async () => {
  await withCanvas(async (url, open) => {
    const browser = await chromium.launch();
    try {
      const issue = await putBriefing(url);
      const { page } = await open(browser, url, { width: 390, height: 844 });
      await page.getByRole('navigation', { name: 'To read' }).getByRole('button').click();
      const sheet = page.getByRole('region', { name: 'Sheet' });
      await sheet.getByRole('button', { name: /Which floor tiles/ }).waitFor();
      await shot(page, '390-sheet');
      await finishBriefing(url, issue);
      await sheet.waitFor({ state: 'detached' });
      await putBriefing(url, '2027-01-03');
      await page.getByRole('navigation', { name: 'To read' }).getByRole('button').click();
      await key(page, 'Seen').click();
      await row(page, 'Which floor tiles').waitFor();
      expect(await page.getByRole('navigation', { name: 'To read' }).count()).toBe(0);
    } finally {
      await browser.close();
    }
  });
}, 60_000);

test('the call and a begun message survive the change of view, with one call bar', async () => {
  await withCanvas(async (url, open) => {
    const browser = await chromium.launch();
    try {
      const { page } = await open(browser, url, { width: 390, height: 844 });
      await key(page, 'Start call').click();
      await page.waitForFunction(() =>
        [...document.querySelectorAll('button')].some(
          (node) => node.getAttribute('aria-label') === 'Mute microphone' && !node.disabled,
        ),
      );
      expect(new URL(page.url()).pathname).toBe('/canvas');
      const bar = page.getByRole('region', { name: 'Current call' });
      expect(await bar.count()).toBe(1);
      for (const name of ['Mute microphone', 'Write a message', 'End call'])
        expect((await rect(bar.getByRole('button', { name, exact: true }))).height).toBeGreaterThan(
          43,
        );

      await key(page, 'Write a message').click();
      const field = page.getByRole('textbox', { name: 'Message' });
      await field.fill('Half a thought');
      await shot(page, '390-call-text');
      await field.press('Escape');
      expect(await field.count()).toBe(0);

      await key(page, 'Conversations').click();
      await page.waitForURL((address) => address.pathname !== '/canvas');
      expect(await bar.count()).toBe(1);
      expect(await field.inputValue()).toBe('Half a thought');
      await key(page, 'Show conversations').click();
      await page.getByRole('button', { name: 'Canvas', exact: true }).click();
      await page.waitForURL('**/canvas');
      await key(page, 'Write a message').click();
      expect(await field.inputValue()).toBe('Half a thought');
      expect(await field.count()).toBe(1);
      await bar.getByRole('button', { name: 'End call', exact: true }).click();
      await key(page, 'Start call').waitFor();
    } finally {
      await browser.close();
    }
  });
}, 60_000);

test('on a desktop one question stands beside the list', async () => {
  await withCanvas(async (url, open) => {
    const browser = await chromium.launch();
    try {
      for (const viewport of [
        { width: 1440, height: 900 },
        { width: 2560, height: 1067 },
      ]) {
        const { page } = await open(browser, url, viewport);
        const heading = page.getByRole('heading', { name: 'Which floor tiles do we order?' });
        await heading.waitFor();
        const list = await rect(page.getByRole('navigation', { name: 'Questions' }));
        const detail = await rect(question(page));
        expect(detail.x).toBeGreaterThanOrEqual(list.x + list.width);
        expect(detail.y + detail.height).toBeLessThanOrEqual(viewport.height);
        await shot(page, `${viewport.width}-choice`);
        await row(page, 'Send the invitation').click();
        await page.getByRole('region', { name: 'What you approve' }).waitFor();
        const approve = question(page).getByRole('button', { name: 'A Send it' });
        await approve.click({ trial: true });
        await shot(page, `${viewport.width}-approval`);
        await page.close();
      }
    } finally {
      await browser.close();
    }
  });
}, 60_000);
