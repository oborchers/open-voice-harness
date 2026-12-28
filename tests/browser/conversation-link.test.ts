import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conversationId } from '@ovh/core';
import type { SessionId } from '@ovh/core/contracts';
import { FakeLive } from '@ovh/live';
import type { Browser, Page } from 'playwright';
import { chromium } from './engines';
import { startTestRuntime } from '../fixtures/runtime';
import { fakeIdp } from '../fixtures/oidc-provider';
import { tlsFixture } from '../fixtures/browser-tls';

const alpha = 'Alpha opening line';
const beta = 'Beta opening line';
const unknownId = 'conv_' + '0'.repeat(25) + '1';
const sizes = [
  ['phone', 390, 844],
  ['phone-keyboard', 390, 420],
  ['phone-landscape', 844, 390],
  ['desktop-wide', 1440, 900],
  ['desktop', 1280, 720],
] as const;

function start() {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-browser-link-')));
  const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-browser-link-other-')));
  const home = join(cwd, 'home');
  mkdirSync(home);
  const runtime = startTestRuntime({ cwd, home, port: 0 }, { live: () => new FakeLive() });
  const { store } = runtime;
  const say = (id: SessionId, text: string) =>
    store.transcript(id, { role: 'user', text, origin: 'typed', hearing: 'received' });
  const a = store.conversations.selected(cwd)!;
  // The last conversation created is the selected one, and the one deleted must not be it.
  const gone = store.create(cwd).id;
  const b = store.create(cwd).id;
  const foreign = store.create(elsewhere).id;
  say(a, alpha);
  say(b, beta);
  say(gone, 'Gone opening line');
  say(foreign, 'Foreign opening line');
  const close = () => {
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
    rmSync(elsewhere, { force: true, recursive: true });
  };
  return { runtime, cwd, home, a, b, gone, foreign, close, id: conversationId };
}

const transcript = (page: Page) => page.getByRole('log');
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Conversations' });

async function screenshots(browser: Browser, origin: string, path: string, name: string) {
  const directory = process.env['OVH_ROUTE_SCREENSHOTS'];
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  for (const [label, width, height] of sizes) {
    const page = await browser.newPage({
      viewport: { width, height },
      isMobile: width < 600 || height < 450,
      hasTouch: width < 600 || height < 450,
    });
    await page.goto(origin + path);
    await page
      .getByRole('log')
      .or(page.getByRole('heading', { level: 2 }))
      .first()
      .waitFor();
    await page.screenshot({ path: join(directory, `${name}-${label}.png`) });
    await page.close();
  }
}

test('a conversation address shows only its history, survives a reload and follows back and forward', async () => {
  const f = start();
  const browser = await chromium.launch();
  try {
    const origin = f.runtime.url.replace(/\/$/, '');
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const writes: string[] = [];
    const sockets: string[] = [];
    page.on('request', (request) => {
      if (request.method() !== 'GET')
        writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
    });
    page.on('websocket', (socket) => sockets.push(socket.url()));
    const a = f.id(f.a);
    const b = f.id(f.b);
    const response = await page.goto(`${origin}/c/${a}`);
    expect(response?.status()).toBe(200);
    await transcript(page).getByText(alpha).waitFor();
    expect(new URL(page.url()).pathname).toBe(`/c/${a}`);
    await screenshots(browser, origin, `/c/${a}`, 'link-open');

    await page.reload();
    await transcript(page).getByText(alpha).waitFor();
    expect(new URL(page.url()).pathname).toBe(`/c/${a}`);

    const list = sidebar(page);
    await list.getByRole('button', { name: beta, exact: true }).click();
    await page.waitForURL(`**/c/${b}`);
    await transcript(page).getByText(beta).waitFor();
    await page.goBack();
    await page.waitForURL(`**/c/${a}`);
    await transcript(page).getByText(alpha).waitFor();
    await page.goForward();
    await page.waitForURL(`**/c/${b}`);
    await transcript(page).getByText(beta).waitFor();
    await page.goBack();
    await page.waitForURL(`**/c/${a}`);
    await transcript(page).getByText(alpha).waitFor();
    // Only reading happened: nothing was resumed, written or called.
    expect(writes.filter((line) => !/\/v1\/(events|audio)/.test(line))).toEqual([]);
    expect(sockets.filter((url) => url.includes('/v1/audio'))).toEqual([]);
    expect(await page.getByRole('button', { name: 'End call' }).count()).toBe(0);
  } finally {
    await browser.close();
    f.close();
  }
}, 30000);

test('a running call in another conversation continues while a link is opened', async () => {
  const f = start();
  const browser = await chromium.launch();
  try {
    const origin = f.runtime.url.replace(/\/$/, '');
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () =>
        Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
    });
    await page.goto(`${origin}/c/${f.id(f.a)}`);
    await page.getByRole('button', { name: 'Start call' }).click();
    await page.getByText('Listening', { exact: true }).waitFor();
    await sidebar(page).getByRole('button', { name: beta, exact: true }).click();
    await page.waitForURL(`**/c/${f.id(f.b)}`);
    await transcript(page).getByText(beta).waitFor();
    // A second tab opens the other conversation by its link while the first tab keeps the call.
    const second = await context.newPage();
    await second.goto(`${origin}/c/${f.id(f.b)}`);
    await transcript(second).getByText(beta).waitFor();
    const call = page.getByRole('region', { name: 'Current call' });
    await call.getByRole('button', { name: 'End call', exact: true }).waitFor();
    // Opening the other conversation only shows its history; the call belongs to the first one.
    await page.goBack();
    await page.waitForURL(`**/c/${f.id(f.a)}`);
    await call.getByRole('button', { name: 'End call', exact: true }).waitFor();
  } finally {
    await browser.close();
    f.close();
  }
}, 30000);

test('unknown, deleted, foreign and unreadable addresses show the same quiet page', async () => {
  const f = start();
  const browser = await chromium.launch();
  try {
    const origin = f.runtime.url.replace(/\/$/, '');
    expect(
      (
        await fetch(`${origin}/v1/conversations/${f.id(f.gone)}`, {
          method: 'DELETE',
          headers: { 'Idempotency-Key': 'delete-gone' },
        })
      ).status,
    ).toBe(200);
    const paths = [
      `/c/${unknownId}`,
      `/c/${f.id(f.gone)}`,
      `/c/${f.id(f.foreign)}`,
      '/c/not-an-id',
    ];
    const api = await Promise.all(
      paths.slice(0, 3).map(async (path) => {
        const response = await fetch(`${origin}/v1/conversations/${path.slice(3)}`);
        return [response.status, await response.text()] as const;
      }),
    );
    expect(new Set(api.map(([status]) => status))).toEqual(new Set([404]));
    expect(new Set(api.map(([, text]) => text)).size).toBe(1);
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const shown: string[] = [];
    const failed: string[] = [];
    page.on('response', (r) => {
      if (r.status() >= 500) failed.push(`${r.status()} ${new URL(r.url()).pathname}`);
    });
    for (const path of paths) {
      const response = await page.goto(origin + path);
      expect(response?.status()).toBe(200);
      const quiet = page.getByRole('region', { name: 'This conversation isn’t available' });
      await quiet.waitFor();
      shown.push(await quiet.innerText());
      expect(new URL(page.url()).pathname).toBe(path);
      expect(await page.locator('textarea').count()).toBe(0);
      expect(
        await page
          .locator('main')
          .getByText(/opening line/)
          .count(),
      ).toBe(0);
    }
    expect(new Set(shown).size).toBe(1);
    expect(failed).toEqual([]);
    await screenshots(browser, origin, paths[0]!, 'link-unavailable');
    await page.getByRole('button', { name: 'Start a new conversation' }).click();
    await page.getByRole('heading', { name: 'What can I do for you?' }).waitFor();
    expect(new URL(page.url()).pathname).toBe('/');
  } finally {
    await browser.close();
    f.close();
  }
}, 30000);

test('Copy link in the conversation menu copies a link with only the public ID', async () => {
  const f = start();
  const browser = await chromium.launch();
  try {
    const origin = f.runtime.url.replace(/\/$/, '');
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    const page = await context.newPage();
    await page.goto(origin + '/');
    const list = sidebar(page);
    await list.getByRole('button', { name: `Options for ${beta}`, exact: true }).click();
    await page.getByRole('menuitem', { name: 'Copy link', exact: true }).click();
    await page.getByText('Link copied.').waitFor();
    const link = await page.evaluate(() => navigator.clipboard.readText());
    expect(link).toBe(`${origin}/c/${f.id(f.b)}`);
    expect(link).not.toContain(f.cwd);
    // The copied link opens the same conversation in a fresh page.
    const fresh = await context.newPage();
    await fresh.goto(link);
    await transcript(fresh).getByText(beta).waitFor();
  } finally {
    await browser.close();
    f.close();
  }
}, 30000);

test('sign-in returns to the conversation that started it', async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-browser-link-oidc-')));
  const cleanup: (() => void | Promise<void>)[] = [
    () => rmSync(cwd, { force: true, recursive: true }),
  ];
  try {
    const home = join(cwd, 'home');
    mkdirSync(home);
    const idp = fakeIdp();
    cleanup.unshift(() => idp.stop());
    const proxy = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      tls: tlsFixture(cwd),
      fetch(request) {
        const { pathname, search } = new URL(request.url);
        return fetch(new URL(pathname + search, runtime.url), {
          method: request.method,
          headers: request.headers,
          redirect: 'manual',
          ...(request.body ? { body: request.body } : {}),
        });
      },
    });
    cleanup.unshift(() => proxy.stop(true));
    const origin = proxy.url.origin;
    writeFileSync(
      join(home, 'config.toml'),
      `config_version=1
[server]
public_url="${origin}"
[auth]
mode="oidc"
[auth.oidc]
issuer="${idp.issuer}"
client_id="test-client"
allowed_users=[{claim="sub",value="allowed"}]`,
    );
    const runtime = startTestRuntime({ cwd, home, port: 0 }, { live: () => new FakeLive() });
    cleanup.unshift(runtime.close);
    const { store } = runtime;
    const a = store.conversations.selected(cwd)!;
    store.transcript(a, { role: 'user', text: alpha, origin: 'typed', hearing: 'received' });
    const path = `/c/${conversationId(a)}`;
    const browser = await chromium.launch();
    cleanup.unshift(() => browser.close());
    const page = await browser.newPage({ ignoreHTTPSErrors: true });
    // A signed-out visit gets the sign-in page and no hint whether the conversation exists.
    const denied = await page.goto(origin + path);
    expect(denied?.status()).toBe(401);
    expect(await page.content()).not.toContain(alpha);
    await page.getByRole('link', { name: 'Sign in' }).click();
    await page.waitForURL(origin + path);
    await transcript(page).getByText(alpha).waitFor();
    // A return target that is not one well-formed conversation falls back to the start view.
    const other = await browser.newPage({ ignoreHTTPSErrors: true });
    for (const bad of [
      '/c/short',
      `/c/${conversationId(a).slice(0, -1)}`,
      `/c/${conversationId(a).toLowerCase()}`,
    ]) {
      await other.goto(`${origin}/auth/login?returnTo=${encodeURIComponent(bad)}`);
      await other.waitForURL(origin + '/');
    }
    // The same login with the well-formed ID returns to it.
    await other.goto(`${origin}/auth/login?returnTo=${encodeURIComponent(path)}`);
    await other.waitForURL(origin + path);
  } finally {
    for (const close of cleanup) await close();
  }
}, 40000);
