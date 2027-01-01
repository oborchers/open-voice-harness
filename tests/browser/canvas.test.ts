import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LiveSocketFactory } from '@ovh/core/contracts';
import type { Locator, Page, Route } from 'playwright';
import { chromium } from './engines';
import { startTestRuntime } from '../fixtures/runtime';
import { localMediaPeer } from './rtc-peer';
import { decision } from '../unit/web-canvas-fixtures';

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

const draft = 'art_00000000000000000000000001';
/** Invented questions of invented agents. */
const questions = () => [
  decision(1, {
    question: 'Which floor tiles do we order?',
    sender: 'kitchen-agent',
    topic: 'Kitchen renovation',
    context: 'Both fit the budget. The delivery date differs.',
    options: [
      { id: 'A', label: 'Grey', detail: 'In stock' },
      { id: 'B', label: 'White', detail: 'Two weeks longer' },
    ],
    recommendation: 'A, because it is in stock.',
  }),
  decision(
    2,
    {
      question: 'Send the invitation to the team?',
      sender: 'office-agent',
      form: 'approval',
      options: [
        { id: 'A', label: 'Send it' },
        { id: 'B', label: 'Do not send' },
      ],
      approval: {
        action: 'Send this mail',
        account: 'office@example.test',
        recipients: ['team@example.test'],
        subject: 'Summer party',
        text: 'Hello all,\nthe summer party is on Friday at five. Bring a friend.\nSee you there.',
      },
      deadline: '2030-07-01T15:00:00.000Z',
    },
    { fingerprint: 'print-1' },
  ),
  decision(3, {
    question: 'Which headline goes on the start page?',
    sender: 'website-agent',
    refs: [draft],
    series: { key: 'site', edition: '1', title: 'Start page' },
  }),
  decision(4, {
    question: 'Which picture goes on the start page?',
    sender: 'website-agent',
    series: { key: 'site', edition: '1', title: 'Start page' },
  }),
];

const artifact = {
  id: draft,
  sessionId: 'ses_00000000000000000000000001',
  kind: 'artifact',
  state: 'closed',
  data: {
    title: 'Two headlines',
    text: '- **A** Fresh bread every morning\n- **B** Your bakery around the corner',
    revision: 1,
    changedBy: 'client',
  },
};

/** The decision routes come with their own change, so the browser gets them from here. */
async function decisions(page: Page) {
  const held = questions();
  const network = { lost: false };
  const answers: unknown[] = [];
  await page.route(/\/v1\/artifacts\/art_/, (route) => route.fulfill({ json: artifact }));
  await page.route(/\/v1\/decisions/, async (route: Route) => {
    const request = route.request();
    const id = /\/v1\/decisions\/([^/?]+)/.exec(request.url())?.[1];
    if (request.method() === 'GET') return route.fulfill({ json: { decisions: held } });
    if (network.lost) return route.abort();
    const answer = request.postDataJSON() as { kind: string };
    answers.push(answer);
    const at = held.findIndex((one) => one.id === id);
    held[at] = { ...held[at]!, state: 'answered' };
    return route.fulfill({ json: held[at] });
  });
  return { network, answers };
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
  const server = await decisions(page);
  await page.goto('/');
  await page.waitForURL('**/canvas');
  await row(page, 'Which floor tiles').waitFor();
  return { page, server };
}

const shot = async (page: Page, name: string) => {
  if (screenshots) await page.screenshot({ path: join(screenshots, `canvas-${name}.png`) });
};

test('on a phone the questions are answered with one thumb, also over a lost connection', async () => {
  await withCanvas(async (url, open) => {
    const browser = await chromium.launch();
    try {
      const { page, server } = await open(browser, url, { width: 390, height: 844 });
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

      server.network.lost = true;
      await question(page).getByRole('button', { name: 'A Grey In stock' }).click();
      await page.getByText('Not received yet').waitFor();
      await shot(page, '390-not-received');
      server.network.lost = false;
      await key(page, 'Try again').click();

      await page.getByRole('heading', { name: 'Send the invitation to the team?' }).waitFor();
      await page.getByText('Once your answer reaches the agent, there is no way back.').waitFor();
      await shot(page, '390-approval');
      await question(page).getByRole('button', { name: 'A Send it' }).click();
      await page.getByRole('heading', { name: 'Which headline goes' }).waitFor();
      await page.getByRole('region', { name: 'Two headlines' }).waitFor();
      await shot(page, '390-series');
      expect(server.answers).toHaveLength(2);

      // The browser's Back closes the question and nothing else.
      await page.goBack();
      await row(page, 'Start page').waitFor();
      expect(await question(page).count()).toBe(0);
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
