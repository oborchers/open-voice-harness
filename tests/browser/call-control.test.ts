import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CallStatus } from '@ovh/core/contracts';
import { FakeLive } from '@ovh/live';
import { chromium, type Page } from 'playwright';
import { tlsFixture } from '../fixtures/browser-tls';
import { fakeIdp } from '../fixtures/oidc-provider';
import { startTestRuntime } from '../fixtures/runtime';

function relay(origin: URL, request: Request): Promise<WebSocket> {
  const AudioSocket = WebSocket as unknown as {
    new (url: string, options: Bun.WebSocketOptions): WebSocket;
  };
  const url = new URL('/v1/audio', origin);
  url.protocol = 'ws:';
  const headers = new Headers();
  for (const name of ['Host', 'Origin', 'Cookie', 'User-Agent', 'Sec-Fetch-Site']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const upstream = new AudioSocket(url.href, {
    headers: Object.fromEntries(headers),
    protocols: ['ovh.audio.v1'],
  });
  upstream.binaryType = 'arraybuffer';
  return new Promise((resolve, reject) => {
    upstream.onopen = () => resolve(upstream);
    upstream.onerror = () => reject(new Error('Fixture audio upgrade failed'));
  });
}

interface AudioPeer {
  upstream: WebSocket;
}

function browserProxy(cwd: string, target: () => URL) {
  let offline = false;
  const clients = new Set<Bun.ServerWebSocket<AudioPeer>>();
  const server = Bun.serve<AudioPeer>({
    hostname: '127.0.0.1',
    port: 0,
    tls: tlsFixture(cwd),
    async fetch(request, server) {
      const { pathname, search } = new URL(request.url);
      if (pathname === '/v1/audio') {
        if (offline) return new Response('Test network loss', { status: 503 });
        const upstream = await relay(target(), request);
        if (
          server.upgrade(request, {
            data: { upstream },
            headers: { 'Sec-WebSocket-Protocol': 'ovh.audio.v1' },
          })
        )
          return;
        upstream.close();
        return new Response('Audio upgrade required', { status: 400 });
      }
      const headers = new Headers(request.headers);
      // Bun fetch decodes compressed upstream bodies before returning them.
      headers.set('Accept-Encoding', 'identity');
      return fetch(new URL(pathname + search, target()), {
        method: request.method,
        headers,
        redirect: 'manual',
        signal: request.signal,
        ...(request.body ? { body: request.body } : {}),
      });
    },
    websocket: {
      open(socket) {
        clients.add(socket);
        socket.data.upstream.onmessage = ({ data }) =>
          socket.send(typeof data === 'string' ? data : new Uint8Array(data));
        socket.data.upstream.onclose = () => socket.close();
      },
      message(socket, message) {
        socket.data.upstream.send(message);
      },
      close(socket) {
        clients.delete(socket);
        socket.data.upstream.close();
      },
    },
  });
  return {
    server,
    lose() {
      offline = true;
      for (const client of clients) client.close(1012);
    },
    restore() {
      offline = false;
    },
  };
}

class ObservedLive extends FakeLive {
  providerGen = 0;
  override connect(input: Parameters<FakeLive['connect']>[0]): void {
    this.providerGen = input.providerGen;
    super.connect(input);
  }
  get open(): boolean {
    return this.accepts(this.providerGen);
  }
}

function callFixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-browser-calls-'));
  const cleanup: (() => void | Promise<void>)[] = [
    () => rmSync(cwd, { force: true, recursive: true }),
  ];
  try {
    const home = join(cwd, 'home');
    mkdirSync(home);
    const idp = fakeIdp();
    cleanup.unshift(idp.stop);
    const audio = browserProxy(cwd, () => new URL(runtime.url));
    const proxy = audio.server;
    cleanup.unshift(() => proxy.stop(true));
    writeFileSync(
      join(home, 'config.toml'),
      `config_version=1
[server]
public_url="${proxy.url.origin}"
[auth]
mode="oidc"
[auth.oidc]
issuer="${idp.issuer}"
client_id="test-client"
allowed_users=[{claim="sub",value="allowed"}]
`,
    );
    const live = new ObservedLive();
    const runtime = startTestRuntime({ cwd, home, port: 0 }, { live: () => live });
    cleanup.unshift(runtime.close);
    return { url: proxy.url, live, cleanup, audio };
  } catch (error) {
    for (const close of cleanup) void close();
    throw error;
  }
}

function banner(page: Page) {
  return page.getByRole('region', { name: 'Current call' });
}
async function signIn(page: Page, base: URL) {
  page.setDefaultTimeout(7500);
  await page.goto(new URL('/auth/login', base).href);
  await page.getByText('Signed in', { exact: true }).waitFor();
}
async function status(page: Page) {
  const result = await page.request.get('/v1/call');
  expect(result.status()).toBe(200);
  return ((await result.json()) as CallStatus).call;
}

test('another signed-in browser can see and end exactly the call on the phone', async () => {
  const fixture = callFixture();
  try {
    const browser = await chromium.launch();
    fixture.cleanup.unshift(() => browser.close());
    const phone = await browser.newPage({
      baseURL: fixture.url.href,
      ignoreHTTPSErrors: true,
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
    });
    const desktop = await browser.newPage({
      baseURL: fixture.url.href,
      ignoreHTTPSErrors: true,
      viewport: { width: 1200, height: 900 },
    });
    await phone.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () =>
        Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
    });
    await desktop.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => {
        document.documentElement.dataset['microphoneRequested'] = 'true';
        return Promise.reject(new Error('The observer needs no microphone'));
      };
    });
    const { audio } = fixture;
    await signIn(phone, fixture.url);
    await signIn(desktop, fixture.url);
    const anonymous = await browser.newContext({
      baseURL: fixture.url.href,
      ignoreHTTPSErrors: true,
    });
    expect((await anonymous.request.get('/v1/call')).status()).toBe(401);

    await phone.bringToFront();
    await phone.getByRole('button', { name: 'Start conversation', exact: true }).tap();
    await banner(phone).getByText('This browser').waitFor();
    await desktop.bringToFront();
    const onDesktop = banner(desktop);
    await onDesktop.getByText('Call in progress').waitFor();
    await onDesktop.getByText('iPhone', { exact: true }).waitFor();
    await onDesktop
      .getByLabel('Call duration')
      .filter({ hasNotText: /^0:00$/ })
      .waitFor();
    const original = (await status(desktop))!;
    const endPath = `/v1/call/${original.id}/end`;
    expect(
      (await anonymous.request.post(endPath, { headers: { Origin: fixture.url.origin } })).status(),
    ).toBe(401);
    expect(fixture.live.open).toBe(true);

    audio.lose();
    await onDesktop.getByText('Call connection lost').waitFor();
    expect((await status(desktop))?.id).toBe(original.id);
    audio.restore();
    await onDesktop.getByText('Call in progress').waitFor();
    expect((await status(desktop))?.id).toBe(original.id);

    await desktop.goto(new URL('/settings', fixture.url).href);
    const end = desktop.waitForResponse(
      (response) => response.request().method() === 'POST' && response.url().endsWith(endPath),
    );
    await onDesktop.getByRole('button', { name: 'End call', exact: true }).click();
    expect(await (await end).json()).toEqual({ ended: true });
    await phone.bringToFront();
    await phone.getByText('The call was ended on the server.', { exact: true }).waitFor();
    await Promise.all([
      banner(phone).waitFor({ state: 'hidden' }),
      onDesktop.waitFor({ state: 'hidden' }),
    ]);
    expect(fixture.live.open).toBe(false);

    await phone.getByRole('button', { name: 'Resume conversation', exact: true }).tap();
    await desktop.bringToFront();
    await onDesktop.getByText('Call in progress').waitFor();
    const successor = (await status(desktop))!;
    expect(successor.conversationId).toBe(original.conversationId);
    expect(successor.id).not.toBe(original.id);
    expect(
      await (
        await desktop.request.post(endPath, { headers: { Origin: fixture.url.origin } })
      ).json(),
    ).toEqual({ ended: false });
    expect(fixture.live.open).toBe(true);
    expect(await desktop.locator('html').getAttribute('data-microphone-requested')).toBeNull();
  } finally {
    for (const close of fixture.cleanup) await close();
  }
}, 30_000);
