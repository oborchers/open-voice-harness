import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright';
import { chromium } from './engines';
import { startTestRuntime } from '../fixtures/runtime';
import type { LiveSocketFactory } from '@ovh/core/contracts';
import { responsesPeer } from '../integration/responses-peer';
import { localMediaPeer } from './rtc-peer';

const config = `config_version=1
[profile.live]
adapter = "gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
voice = "nuri"
responsesModel = "gpt-6-luna"
`;
/** A provider that accepts every session, so the page is ready without a network. */
const providers: LiveSocketFactory = {
  open(events) {
    queueMicrotask(() => events.open());
    return {
      send: () => true,
      close: () => events.closed(),
    };
  },
};

test('unsent text returns after a reload, per conversation, and nothing is sent by it', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-draft-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), config);
  const peer = responsesPeer();
  peer.release();
  const runtime = startTestRuntime(
    { home, cwd, port: 0 },
    {
      liveSockets: providers,
      textModelHttp: (_url, init) => fetch(`${peer.url}/responses`, init),
      liveModelGet: () => Promise.resolve({ data: [] }),
    },
  );
  const browser = await chromium.launch();
  const sizes = [
    { width: 390, height: 844 },
    { width: 1440, height: 900 },
  ] as const;
  const field = (page: Page) => page.getByRole('textbox', { name: 'Message' });
  try {
    const context = await browser.newContext({ baseURL: runtime.url, viewport: sizes[1] });
    await localMediaPeer(context);
    const page = await context.newPage();
    page.setDefaultTimeout(7500);
    await page.goto('/');
    await field(page).fill('Opening message');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.getByRole('log').getByText('Opening message').waitFor();
    const posts: string[] = [];
    page.on('request', (request) => {
      if (request.method() === 'POST') posts.push(request.url());
    });
    while (peer.requests.length < 1) await page.waitForTimeout(50);
    await page.waitForTimeout(300);
    const requests = peer.requests.length;
    const before = posts.length;
    await field(page).fill('Draft in first conversation');
    await page.reload();
    expect(await field(page).inputValue()).toBe('Draft in first conversation');
    await page.waitForTimeout(300);
    expect(peer.requests.length).toBe(requests);
    expect(posts.length).toBe(before);
    // A second conversation keeps its own draft, and the first one is untouched.
    const first = page.url();
    await page.getByRole('button', { name: 'New conversation' }).first().click();
    await field(page).fill('Draft on the start page');
    await page.reload();
    expect(await field(page).inputValue()).toBe('Draft on the start page');
    await page.goto(first);
    expect(await field(page).inputValue()).toBe('Draft in first conversation');
    // Another tab of the same browser has its own session storage and sees no draft.
    const other = await context.newPage();
    await other.setViewportSize(sizes[0]);
    await other.goto(first);
    expect(await field(other).inputValue()).toBe('');
    await other.close();
    // Sending removes the draft for good.
    const accepted = page.waitForResponse((response) => response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await accepted;
    await page.getByRole('log').getByText('Draft in first conversation').waitFor();
    await page.waitForFunction(
      () =>
        !Object.keys(sessionStorage).some(
          (k) =>
            k.startsWith('ovh.draft.') && sessionStorage.getItem(k)?.includes('Draft in first'),
        ),
    );
    await page.reload();
    expect(await field(page).inputValue()).toBe('');
    await page.close();
  } finally {
    await browser.close();
    runtime.close();
    peer.close();
    rmSync(cwd, { force: true, recursive: true });
  }
}, 60_000);
