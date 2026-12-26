import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseId } from '@ovh/core/contracts';
import type { CallStatus, LiveEvent, RequestAnswer } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { chromium, type Locator, type Page } from 'playwright';
import { tlsFixture } from '../fixtures/browser-tls';
import { fakeIdp } from '../fixtures/oidc-provider';
import { startTestRuntime } from '../fixtures/runtime';
import { relayDefinition, RelayLive } from '../fixtures/relay-live';
import { rpc } from '../integration/mcp-helper';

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
  phone: boolean;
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
        const phone = request.headers.get('User-Agent')?.includes('iPhone') ?? false;
        if (offline && phone) return new Response('Test network loss', { status: 503 });
        const upstream = await relay(target(), request);
        if (
          server.upgrade(request, {
            data: { upstream, phone },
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
      for (const client of clients) {
        if (client.data.phone) client.close(1012);
      }
    },
    restore() {
      offline = false;
    },
  };
}

class ObservedLive extends RelayLive {
  providerGen = 0;
  connections = 0;
  private observe?: (event: LiveEvent) => void;
  private readonly subscribers: ((event: LiveEvent) => void)[] = [];
  override connect(input: Parameters<RelayLive['connect']>[0]): void {
    this.connections++;
    this.providerGen = input.providerGen;
    super.connect(input);
  }
  override subscribe(listener: (event: LiveEvent) => void) {
    this.observe = listener;
    this.subscribers.push(listener);
    return super.subscribe(listener);
  }
  /** A tool call of the model reaches every part that listens to the provider. */
  callTool(name: string, input: object) {
    const event: LiveEvent = {
      type: 'toolRequested',
      providerGen: this.providerGen,
      callId: name,
      callScope: 'fixture',
      responseId: name,
      name,
      arguments: JSON.stringify(input),
    };
    for (const listener of this.subscribers) listener(event);
  }
  say(text: string, inputId?: string) {
    this.observe?.({
      type: 'transcript',
      providerGen: this.providerGen,
      role: 'user',
      text,
      ...(inputId ? { inputId } : {}),
    });
  }
  hangup() {
    this.observe?.({ type: 'closed', providerGen: this.providerGen, reason: 'remote_hangup' });
  }
  play() {
    // Controlled audio gives the real browser player an output to interrupt.
    for (let position = 0; position < 72_000; position += 2400) {
      const samples = Int16Array.from({ length: 2400 }, (_, i) =>
        Math.round(Math.sin((position + i) / 18) * 8000),
      );
      this.observe?.({
        type: 'audio',
        providerGen: this.providerGen,
        attribution: 'unknown',
        segment: 0,
        position,
        audio: Buffer.from(samples.buffer).toString('base64'),
      });
    }
  }
  get open(): boolean {
    return this.accepts(this.providerGen);
  }
}

function callFixture(leaveSeconds = 20) {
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
[profile.live]
adapter="relay"
[profile.recovery]
leaveSeconds=${leaveSeconds}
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
    const options = { cwd, home, port: 0 };
    const runtime = startTestRuntime(options, {
      liveDefinitions: [relayDefinition(() => live)],
    });
    cleanup.unshift(runtime.close);
    return { url: proxy.url, live, runtime, cleanup, audio, options };
  } catch (error) {
    for (const close of cleanup) void close();
    throw error;
  }
}

function banner(page: Page) {
  return page.getByRole('region', { name: 'Current call' });
}

/** Record actual Web Audio starts, retaining the asset URL through decoding. */
function observeEarcons() {
  const paths = new WeakMap<ArrayBuffer | AudioBuffer, string>();
  const played: string[] = [];
  const decoded: string[] = [];
  Object.assign(window, { testEarcons: played, testDecodedEarcons: decoded });
  // eslint-disable-next-line @typescript-eslint/unbound-method -- The wrapper passes its native receiver through call.
  const bytes = Response.prototype.arrayBuffer;
  Response.prototype.arrayBuffer = async function () {
    const data = await bytes.call(this);
    paths.set(data, this.url);
    return data;
  };
  // eslint-disable-next-line @typescript-eslint/unbound-method -- The wrapper passes its native receiver through call.
  const decode = AudioContext.prototype.decodeAudioData;
  AudioContext.prototype.decodeAudioData = async function (data) {
    const path = paths.get(data);
    const buffer = await decode.call(this, data);
    if (path) {
      paths.set(buffer, path);
      decoded.push(new URL(path).pathname.split('/').at(-1)!);
    }
    return buffer;
  };
  // eslint-disable-next-line @typescript-eslint/unbound-method -- The wrapper passes its native receiver through call.
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (when, offset, duration) {
    start.call(this, when, offset, duration);
    const path = this.buffer && paths.get(this.buffer);
    if (path) played.push(new URL(path).pathname.split('/').at(-1)!);
  };
}

test('a phone reconnects after offline without a socket close or a tap and plays both tones', async () => {
  const fixture = callFixture();
  try {
    const browser = await chromium.launch();
    fixture.cleanup.unshift(() => browser.close());
    const phone = await phonePage(browser, fixture.url);
    await phone.addInitScript(observeEarcons);
    await phone.reload();
    await phone.getByRole('button', { name: 'Start conversation', exact: true }).tap();
    const dock = banner(phone);
    await dock.getByText('Listening', { exact: true }).waitFor();
    const original = (await status(phone))!;
    const taskId = runningTask(fixture, original);
    const workBefore = fixture.runtime.store.record(taskId);
    // The call sounds load beside the call. A sound that is not there yet is left out.
    await phone.waitForFunction(() => {
      const { testDecodedEarcons } = window as unknown as { testDecodedEarcons: string[] };
      return ['lost.wav', 'restored.wav'].every((name) => testDecodedEarcons.includes(name));
    });
    // Keep the socket apparently open, as Safari can during an abrupt radio loss.
    await phone.context().setOffline(true);
    await dock.getByText('Restoring connection', { exact: true }).waitFor();
    await phone.waitForFunction(() =>
      (window as unknown as { testEarcons: string[] }).testEarcons.includes('lost.wav'),
    );
    await phone.context().setOffline(false);
    await dock.getByText('Listening', { exact: true }).waitFor();
    // On a phone the sound follows once the audio clock runs steadily.
    await phone.waitForFunction(() =>
      (window as unknown as { testEarcons: string[] }).testEarcons.includes('restored.wav'),
    );
    const tones = await phone.evaluate(
      () => (window as unknown as { testEarcons: string[] }).testEarcons,
    );
    expect(tones.filter((name) => ['lost.wav', 'restored.wav'].includes(name))).toEqual([
      'lost.wav',
      'restored.wav',
    ]);
    expect(await status(phone)).toMatchObject({
      id: original.id,
      conversationId: original.conversationId,
    });
    expect(fixture.runtime.store.record(taskId)).toEqual(workBefore);
    expect(fixture.live.connections).toBe(1);
    expect(
      fixture.runtime.store.events(0).filter(({ type }) => type === 'call.started'),
    ).toHaveLength(1);
    await dock.getByRole('button', { name: 'End call', exact: true }).tap();
    await phone.getByRole('button', { name: 'Start call', exact: true }).waitFor();
    // Late browser events after hangup must not start another call.
    await phone.context().setOffline(true);
    await phone.context().setOffline(false);
    expect(await status(phone)).toBeNull();
  } finally {
    for (const close of fixture.cleanup) await close();
  }
}, 25_000);
async function signIn(page: Page, base: URL) {
  page.setDefaultTimeout(7500);
  await page.goto(new URL('/auth/login', base).href);
  await page.getByRole('heading', { name: 'What can I do for you?', exact: true }).waitFor();
  expect((await page.request.get('/auth/session')).status()).toBe(200);
}
async function status(page: Page) {
  const result = await page.request.get('/v1/call');
  expect(result.status()).toBe(200);
  return ((await result.json()) as CallStatus).call;
}

function pullToRefreshSuppressed(page: Page) {
  return page.locator('main > header').evaluate((target) => {
    const drag = (type: string, clientY: number) =>
      Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
        touches: [{ clientX: 20, clientY }],
      });
    target.dispatchEvent(drag('touchstart', 40));
    return !target.dispatchEvent(drag('touchmove', 140));
  });
}

async function phonePage(browser: Awaited<ReturnType<typeof chromium.launch>>, url: URL) {
  const phone = await browser.newPage({
    baseURL: url.href,
    ignoreHTTPSErrors: true,
    viewport: { width: 320, height: 640 },
    isMobile: true,
    hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
  });
  await phone.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => {
      const { stream } = new AudioContext().createMediaStreamDestination();
      Object.assign(window, { testMicrophone: stream });
      return Promise.resolve(stream);
    };
  });
  await signIn(phone, url);
  return phone;
}

/** One tap from the hint under the history opens the open requests. */
async function openRequests(page: Page) {
  await page.getByRole('button', { name: /^Waiting for/ }).tap();
}

function playbackInterrupted(fixture: ReturnType<typeof callFixture>) {
  const event = Promise.withResolvers<void>();
  const stop = fixture.runtime.store.subscribe(({ type }) => {
    if (type === 'playback.interrupted') event.resolve();
  });
  const timer = setTimeout(() => event.reject(new Error('No playback interruption arrived')), 7500);
  return event.promise.finally(() => {
    stop();
    clearTimeout(timer);
  });
}

function runningTask(
  fixture: ReturnType<typeof callFixture>,
  call: NonNullable<CallStatus['call']>,
) {
  const sessionId = fixture.runtime.store.events(0).at(-1)!.sessionId;
  const taskId = parseId('task', `task_${'1'.repeat(26)}`);
  fixture.runtime.store.putRecord({
    id: taskId,
    sessionId,
    conversationId: call.conversationId,
    state: 'running',
    data: { agent: 'Report worker', title: 'Summarize sample readings' },
  });
  return taskId;
}

function requests(fixture: ReturnType<typeof callFixture>, taskId: ReturnType<typeof runningTask>) {
  const answers: RequestAnswer[] = [];
  const replyId = parseId('req', `req_${'2'.repeat(26)}`);
  const permissionId = parseId('req', `req_${'3'.repeat(26)}`);
  fixture.runtime.inputs.add(
    {
      requestId: replyId,
      source: 'Test sender',
      question: 'Which sample should the report use?',
      kind: 'input',
      correlationId: 'sample',
      options: [],
      details: {},
    },
    (answer) => Promise.resolve(void answers.push(answer)),
  );
  fixture.runtime.inputs.add(
    {
      requestId: permissionId,
      taskId,
      source: 'worker',
      question: 'Read the sample file?',
      kind: 'permission',
      correlationId: 'read',
      options: [{ id: 'read-once', kind: 'allow_once', label: 'Read once' }],
      details: { rawInput: { path: '/test/readings.txt' } },
    },
    (answer) => Promise.resolve(void answers.push(answer)),
  );
  return { replyId, permissionId, answers };
}

test('one tap resumes the same phone call after reloading the page', async () => {
  const fixture = callFixture();
  try {
    const browser = await chromium.launch();
    fixture.cleanup.unshift(() => browser.close());
    const phone = await phonePage(browser, fixture.url);
    await phone.addInitScript(() => {
      // Reproduce Safari's suspended audio context before the new page has a tap.
      window.AudioContext = class extends AudioContext {
        override resume() {
          if (!navigator.userActivation.isActive) return new Promise<void>(() => {});
          return super.resume();
        }
      };
    });
    const dock = banner(phone);
    await phone.getByRole('button', { name: 'Start conversation', exact: true }).tap();
    await dock.getByText('Listening', { exact: true }).waitFor();
    const original = (await status(phone))!;

    await phone.reload();
    await dock.getByText('Audio paused. Tap to resume your call.', { exact: true }).waitFor();
    await phone.reload();
    await dock.getByText('Audio paused. Tap to resume your call.', { exact: true }).waitFor();
    expect(await status(phone)).toMatchObject({ id: original.id, state: 'disconnected' });
    await dock.getByRole('button', { name: 'Resume audio', exact: true }).tap();
    await dock.getByText('Listening', { exact: true }).waitFor();
    expect(await status(phone)).toMatchObject({
      id: original.id,
      conversationId: original.conversationId,
    });
    expect(fixture.live.connections).toBe(1);
    expect(
      fixture.runtime.store.events(0).filter(({ type }) => type === 'call.started'),
    ).toHaveLength(1);
    await dock.getByRole('button', { name: 'End call', exact: true }).tap();
    await phone.getByRole('button', { name: 'Start call', exact: true }).waitFor();
    await phone.reload();
    await phone.getByRole('button', { name: 'Start call', exact: true }).waitFor();
    expect(await status(phone)).toBeNull();
  } finally {
    for (const close of fixture.cleanup) await close();
  }
}, 25_000);

for (const dismissal of ['speech', 'timeout'])
  test(`reload survives a provider hangup and clears the replay warning after ${dismissal}`, async () => {
    const fixture = callFixture();
    const audioConfiguration = Promise.withResolvers<void>();
    try {
      const browser = await chromium.launch();
      fixture.cleanup.unshift(() => browser.close());
      const phone = await phonePage(browser, fixture.url);
      await phone.getByRole('button', { name: 'Start conversation', exact: true }).tap();
      const dock = banner(phone);
      await dock.getByText('Listening', { exact: true }).waitFor();
      const original = (await status(phone))!;
      const line = 'Continue this conversation after reloading.';
      fixture.live.say(line);
      await phone.getByRole('log').getByText(line, { exact: true }).waitFor();
      const stop = fixture.runtime.store.subscribe(({ type, data }) => {
        if (type === 'session.voice' && (data as { state: string }).state === 'client_away')
          queueMicrotask(() => fixture.live.hangup());
      });
      fixture.cleanup.unshift(stop);

      // Hold browser configuration after the server sends welcome and the gap notice.
      await phone.route('**/earcons/dialing.wav', async (route) => {
        await audioConfiguration.promise;
        await route.continue();
      });
      await phone.reload();
      expect(await status(phone)).toMatchObject({
        id: original.id,
        conversationId: original.conversationId,
        state: 'disconnected',
      });
      await dock.getByRole('button', { name: 'Resume audio', exact: true }).waitFor();
      await dock
        .getByRole('timer', { name: 'Time left to resume' })
        .filter({ hasText: /0:\d\d left/ })
        .waitFor();
      expect((await status(phone))!.reloadRemainingMs).toBeGreaterThan(0);
      expect(fixture.live.connections).toBe(1);
      const browserReady = phone.waitForRequest((request) => {
        if (!request.url().endsWith('/v1/browser-diagnostics') || request.method() !== 'POST')
          return false;
        const batch = request.postDataJSON() as {
          events: { kind: string; name?: string; outcome?: string }[];
        };
        return batch.events.some(
          (event) =>
            event.kind === 'earcon' &&
            event.name === 'restored' &&
            ['started', 'skipped'].includes(event.outcome ?? ''),
        );
      });
      await dock.getByRole('button', { name: 'Resume audio', exact: true }).tap();
      await dock
        .getByText('Some audio could not be replayed after reconnecting.', { exact: true })
        .waitFor();
      expect(await status(phone)).toMatchObject({
        id: original.id,
        conversationId: original.conversationId,
        state: 'ready',
      });
      await phone.getByRole('log').getByText(line, { exact: true }).waitFor();
      if (dismissal === 'speech') {
        // Server readiness and the gap notice do not mean the browser device is ready.
        const early = 'Speech before the browser finishes configuring.';
        fixture.live.say(early, 'before-browser-ready');
        await phone.getByRole('log').getByText(early, { exact: true }).waitFor();
        expect(
          await dock.getByText('Some audio could not be replayed after reconnecting.').isVisible(),
        ).toBe(true);
      }
      audioConfiguration.resolve();
      // VoiceClient emits this earcon only after entering the active phase.
      await browserReady;
      if (dismissal === 'speech') {
        const next = 'Continue after reconnecting.';
        fixture.live.say(next, 'after-browser-ready');
        await phone.getByRole('log').getByText(next, { exact: true }).waitFor();
      }
      await dock.getByText('Listening', { exact: true }).waitFor();
      expect(
        await dock.getByText('Some audio could not be replayed after reconnecting.').count(),
      ).toBe(0);
      expect(fixture.live.connections).toBe(2);
      expect(
        fixture.runtime.store.events(0).filter(({ type }) => type === 'call.started'),
      ).toHaveLength(1);
    } finally {
      audioConfiguration.resolve();
      for (const close of fixture.cleanup) await close();
    }
  }, 25_000);

test('the phone keeps the history visible while the reload countdown runs and after it expires', async () => {
  const leaveSeconds = 7;
  const fixture = callFixture(leaveSeconds);
  try {
    const browser = await chromium.launch();
    fixture.cleanup.unshift(() => browser.close());
    const phone = await phonePage(browser, fixture.url);
    await phone.getByRole('button', { name: 'Start conversation', exact: true }).tap();
    const dock = banner(phone);
    await dock.getByText('Listening', { exact: true }).waitFor();
    const original = (await status(phone))!;
    const line = 'Keep this line visible when the page reloads.';
    fixture.live.say(line);
    const history = phone.getByRole('log');
    await history.getByText(line, { exact: true }).waitFor();

    await phone.reload();
    await dock.getByRole('button', { name: 'Resume audio', exact: true }).waitFor();
    await history.getByText(line, { exact: true }).waitFor();
    expect(await phone.getByRole('dialog').count()).toBe(0);
    const historyBox = (await history.boundingBox())!;
    expect(historyBox.y + historyBox.height).toBeLessThanOrEqual((await dock.boundingBox())!.y);
    const away = (await status(phone))!;
    expect(away.state).toBe('disconnected');
    expect(away.reloadRemainingMs!).toBeGreaterThan(0);
    expect(away.reloadRemainingMs!).toBeLessThanOrEqual(leaveSeconds * 1000);
    const countdown = dock.getByRole('timer', { name: 'Time left to resume' });
    await countdown.filter({ hasText: /0:0[1-7] left/ }).waitFor();
    const first = (await countdown.textContent())!;
    await countdown.filter({ hasNotText: first }).waitFor();
    await history
      .getByText('The call ended. Start a new call to continue.', { exact: true })
      .waitFor();
    expect(await dock.count()).toBe(0);
    expect(await history.getByText(line, { exact: true }).isVisible()).toBe(true);
    expect(fixture.live.connections).toBe(1);
    const start = phone.getByRole('button', { name: 'Start call', exact: true });
    expect(await start.isVisible()).toBe(true);
    await start.tap();
    await dock.getByText('Listening', { exact: true }).waitFor();
    const successor = (await status(phone))!;
    expect(successor.conversationId).toBe(original.conversationId);
    expect(successor.id).not.toBe(original.id);
  } finally {
    for (const close of fixture.cleanup) await close();
  }
}, 25_000);

test('the phone page blocks pull to refresh for the duration of a call', async () => {
  const fixture = callFixture();
  try {
    const browser = await chromium.launch();
    fixture.cleanup.unshift(() => browser.close());
    const phone = await phonePage(browser, fixture.url);
    expect(await pullToRefreshSuppressed(phone)).toBe(false);
    await phone.getByRole('button', { name: 'Start conversation', exact: true }).tap();
    const dock = banner(phone);
    await dock.getByText('Listening', { exact: true }).waitFor();
    expect(await pullToRefreshSuppressed(phone)).toBe(true);
    expect(
      await phone.locator('html').evaluate((node) => getComputedStyle(node).overscrollBehaviorY),
    ).toBe('none');
    await dock.getByRole('button', { name: 'End call', exact: true }).tap();
    await phone.getByRole('button', { name: 'Start call', exact: true }).waitFor();
    expect(await pullToRefreshSuppressed(phone)).toBe(false);
  } finally {
    for (const close of fixture.cleanup) await close();
  }
}, 25_000);

test('phone call dock keeps live work and routes each answer to its own request', async () => {
  const fixture = callFixture();
  try {
    const browser = await chromium.launch();
    fixture.cleanup.unshift(() => browser.close());
    const phone = await phonePage(browser, fixture.url);
    await phone.getByRole('button', { name: 'Start conversation', exact: true }).tap();
    const dock = banner(phone);
    await dock.getByText('Listening', { exact: true }).waitFor();
    const original = (await status(phone))!;
    const title = 'The blue cup is on the table. '.repeat(5).trim();
    fixture.live.say(title);
    await phone
      .getByRole('heading', { level: 1 })
      .filter({ hasText: /The blue cup/ })
      .waitFor();
    const taskId = runningTask(fixture, original);

    fixture.live.play();
    await dock.getByText('Assistant speaking', { exact: true }).waitFor();
    await dock.getByRole('button', { name: 'Mute microphone' }).tap();
    await dock.getByText('Microphone muted').waitFor();
    const store = fixture.runtime.store;
    const interruptions = () =>
      store.events(0).filter((event) => event.type === 'playback.interrupted').length;
    const before = interruptions();
    await Promise.all([
      playbackInterrupted(fixture),
      dock.getByRole('button', { name: 'Interrupt' }).tap(),
    ]);
    expect(interruptions()).toBe(before + 1);
    await dock.getByText('Microphone muted').waitFor();

    const workBefore = store.record(taskId);
    const requestsBefore = fixture.live.received.length;
    await phone.getByRole('log').getByText(title, { exact: true }).waitFor();
    expect(await status(phone)).toMatchObject({
      id: original.id,
      conversationId: original.conversationId,
    });
    expect(store.record(taskId)).toEqual(workBefore);
    expect(fixture.live.connections).toBe(1);
    expect(fixture.live.received).toHaveLength(requestsBefore);

    const { replyId, permissionId, answers } = requests(fixture, taskId);
    await openRequests(phone);
    const panel = phone.getByRole('complementary', { name: 'Tasks' });
    await panel.getByText('From Test sender').waitFor();
    await panel.getByText('Which sample should the report use?').waitFor();
    await panel.getByText('Read the sample file?').waitFor();
    expect(await panel.getByText('/test/readings.txt', { exact: false }).isVisible()).toBe(true);
    const reply = panel.getByRole('textbox', { name: 'Your answer' });
    await reply.fill('Use the blue sample.');
    await phone.keyboard.press('Escape');
    await openRequests(phone);
    expect(await reply.inputValue()).toBe('Use the blue sample.');
    expect(await reply.evaluate((element) => element === document.activeElement)).toBe(false);
    await panel.getByRole('button', { name: 'Send answer' }).tap();
    await panel.getByText('Which sample should the report use?').waitFor({ state: 'hidden' });
    expect(answers).toEqual([
      { requestId: replyId, outcome: 'answered', text: 'Use the blue sample.' },
    ]);
    await panel.getByRole('button', { name: 'Allow once' }).tap();
    await panel.getByText('Read the sample file?').waitFor({ state: 'hidden' });
    expect(answers[1]).toMatchObject({
      requestId: permissionId,
      optionId: 'read-once',
      scope: 'once',
    });
    await phone.keyboard.press('Escape');
    await dock.getByRole('button', { name: 'Unmute microphone' }).tap();
    await dock.getByText('Listening', { exact: true }).waitFor();
    await dock.getByRole('button', { name: 'End call' }).tap();
    await phone.getByRole('button', { name: 'Start call', exact: true }).waitFor();
    expect(await status(phone)).toBeNull();
    expect(store.record(taskId)?.state).toBe('running');
  } finally {
    for (const close of fixture.cleanup) await close();
  }
}, 30_000);

test('a returning phone leaves the newer desktop call and its running task intact', async () => {
  const fixture = callFixture();
  try {
    const browser = await chromium.launch();
    fixture.cleanup.unshift(() => browser.close());
    const phone = await phonePage(browser, fixture.url);
    const desktop = await browser.newPage({
      baseURL: fixture.url.href,
      ignoreHTTPSErrors: true,
      viewport: { width: 1200, height: 900 },
    });
    await desktop.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () =>
        Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
    });
    await signIn(desktop, fixture.url);

    await phone.bringToFront();
    await phone.getByRole('button', { name: 'Start conversation', exact: true }).tap();
    const phoneCall = banner(phone);
    await phoneCall.getByText('Listening', { exact: true }).waitFor();
    const microphone = await phone.evaluateHandle(
      () =>
        (window as Window & { testMicrophone?: MediaStream }).testMicrophone!.getAudioTracks()[0]!,
    );
    expect(await microphone.evaluate((track) => track.readyState)).toBe('live');
    const original = (await status(phone))!;
    const taskId = runningTask(fixture, original);
    const workBefore = fixture.runtime.store.record(taskId);
    const endPath = `/v1/call/${original.id}/end`;

    fixture.audio.lose();
    await phoneCall.getByText('Restoring connection', { exact: true }).waitFor();
    await desktop.bringToFront();
    const desktopCall = banner(desktop);
    await desktopCall.getByText('Call connection lost').waitFor();
    await desktopCall.getByRole('button', { name: 'Go to call' }).click();
    const end = desktop.waitForResponse(
      (response) => response.request().method() === 'POST' && response.url().endsWith(endPath),
    );
    await desktopCall.getByRole('button', { name: 'End call', exact: true }).click();
    expect(await (await end).json()).toEqual({ ended: true });
    await desktop.getByRole('button', { name: 'Start call', exact: true }).click();
    await desktopCall.getByText('Listening', { exact: true }).waitFor();
    const successor = (await status(desktop))!;
    expect(successor.conversationId).toBe(original.conversationId);
    expect(successor.id).not.toBe(original.id);
    const connections = fixture.live.connections;

    fixture.audio.restore();
    await phone.bringToFront();
    await phone
      .getByText('The previous connection could not be restored. Start a call to continue.', {
        exact: true,
      })
      .waitFor();
    expect(await microphone.evaluate((track) => track.readyState)).toBe('ended');
    expect((await status(desktop))?.id).toBe(successor.id);
    expect(fixture.live.connections).toBe(connections);

    expect(
      await (
        await desktop.request.post(endPath, { headers: { Origin: fixture.url.origin } })
      ).json(),
    ).toEqual({ ended: false });
    expect((await status(desktop))?.id).toBe(successor.id);
    expect(await desktopCall.getByText('Listening', { exact: true }).isVisible()).toBe(true);
    expect(fixture.live.open).toBe(true);
    expect(fixture.runtime.store.record(taskId)).toEqual(workBefore);

    // The existing UI offers Start call once there is no active call.
    await desktop.bringToFront();
    await desktopCall.getByRole('button', { name: 'End call', exact: true }).click();
    await desktop.getByRole('button', { name: 'Start call', exact: true }).waitFor();
    await phone.bringToFront();
    await phone.getByRole('button', { name: 'Start call', exact: true }).tap();
    await banner(phone).getByText('Listening', { exact: true }).waitFor();
    const restarted = (await status(phone))!;
    expect(restarted.conversationId).toBe(original.conversationId);
    expect(restarted.id).not.toBe(successor.id);
  } finally {
    for (const close of fixture.cleanup) await close();
  }
}, 30_000);

test('another signed-in browser can see and end exactly the call on the phone', async () => {
  const fixture = callFixture();
  try {
    const browser = await chromium.launch();
    fixture.cleanup.unshift(() => browser.close());
    const phone = await phonePage(browser, fixture.url);
    const desktop = await browser.newPage({
      baseURL: fixture.url.href,
      ignoreHTTPSErrors: true,
      viewport: { width: 1200, height: 900 },
    });
    await desktop.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => {
        document.documentElement.dataset['microphoneRequested'] = 'true';
        return Promise.reject(new Error('The observer needs no microphone'));
      };
    });
    const { audio } = fixture;
    await signIn(desktop, fixture.url);
    const anonymous = await browser.newContext({
      baseURL: fixture.url.href,
      ignoreHTTPSErrors: true,
    });
    expect((await anonymous.request.get('/v1/call')).status()).toBe(401);

    await phone.bringToFront();
    await phone.getByRole('button', { name: 'Start conversation', exact: true }).tap();
    await banner(phone).getByText('Listening', { exact: true }).waitFor();
    // The phone reads the conversation: its title opens the history, not the header,
    // and the call duration appears once.
    await phone.getByRole('heading', { level: 1 }).waitFor();
    expect(await phone.getByRole('heading', { level: 1 }).count()).toBe(1);
    expect(await phone.locator('header h1').count()).toBe(0);
    expect(await phone.getByLabel('Call duration').count()).toBe(1);
    const phoneCall = banner(phone);
    await phoneCall.getByRole('button', { name: 'End call' }).waitFor();
    await desktop.bringToFront();
    const onDesktop = banner(desktop);
    await onDesktop.getByText('Call in progress').waitFor();
    await onDesktop.getByText('iPhone', { exact: true }).waitFor();
    // The call time sits in the header, next to the side bar button.
    await desktop
      .locator('header')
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
    await phoneCall.getByText('Restoring connection', { exact: true }).waitFor();
    expect(await phoneCall.getByRole('button', { name: 'End call' }).isEnabled()).toBe(true);
    expect((await status(desktop))?.id).toBe(original.id);
    audio.restore();
    await onDesktop.getByText('Call in progress').waitFor();
    expect((await status(desktop))?.id).toBe(original.id);
    expect(fixture.live.connections).toBe(1);

    await desktop.goto(new URL('/settings', fixture.url).href);
    const observed = banner(desktop);
    await observed.getByText('iPhone', { exact: true }).waitFor();
    expect(await observed.getByRole('button', { name: /microphone|Interrupt/ }).count()).toBe(0);
    const end = desktop.waitForResponse(
      (response) => response.request().method() === 'POST' && response.url().endsWith(endPath),
    );
    await observed.getByRole('button', { name: 'End call', exact: true }).click();
    expect(await (await end).json()).toEqual({ ended: true });
    await phone.bringToFront();
    await phone.getByText('The call ended.', { exact: true }).waitFor();
    await Promise.all([
      banner(phone).waitFor({ state: 'hidden' }),
      onDesktop.waitFor({ state: 'hidden' }),
    ]);
    expect(fixture.live.open).toBe(false);

    await phone.getByRole('button', { name: 'Start call', exact: true }).tap();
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

test('End frees the phone page at once and keeps the audio session until the hangup sound is over', async () => {
  const fixture = callFixture();
  try {
    const browser = await chromium.launch();
    fixture.cleanup.unshift(() => browser.close());
    const phone = await phonePage(browser, fixture.url);
    await phone.addInitScript(() => {
      const events: { kind: string; type: string; time: number; duration?: number }[] = [];
      let type = 'auto';
      let ending = false;
      const record = (kind: string, duration?: number) => {
        if (ending)
          events.push({
            kind,
            type,
            time: performance.now(),
            ...(duration === undefined ? {} : { duration }),
          });
      };
      Object.defineProperty(navigator, 'audioSession', {
        value: new (class extends EventTarget {
          state = 'active';
          get type() {
            return type;
          }
          set type(value: string) {
            type = value;
            record('session');
          }
        })(),
      });
      // Preserve the native method and call it with each actual context below.
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const create = AudioContext.prototype.createBufferSource;
      AudioContext.prototype.createBufferSource = function () {
        const source = create.call(this);
        const start = source.start.bind(source);
        source.addEventListener('ended', () => record('ended'));
        source.start = (...args) => {
          record('start', source.buffer?.duration);
          start(...args);
        };
        return source;
      };
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const close = AudioContext.prototype.close;
      AudioContext.prototype.close = function () {
        record('close');
        return close.call(this);
      };
      // eslint-disable-next-line @typescript-eslint/unbound-method
      const stop = MediaStreamTrack.prototype.stop;
      MediaStreamTrack.prototype.stop = function () {
        record('track-stop');
        stop.call(this);
      };
      Object.assign(window, {
        hangupProbe: {
          events,
          begin: () => {
            ending = true;
          },
        },
      });
    });
    await phone.reload();
    await phone.getByRole('button', { name: 'Start conversation', exact: true }).tap();
    await banner(phone).getByText('Listening', { exact: true }).waitFor();
    // Let the ready sound finish so its ended event cannot count as hangup completion.
    await phone.waitForTimeout(3000);
    await phone.evaluate(() =>
      (window as unknown as { hangupProbe: { begin(): void } }).hangupProbe.begin(),
    );
    await banner(phone).getByRole('button', { name: 'End call', exact: true }).tap();
    await phone.getByRole('button', { name: 'Start call', exact: true }).waitFor();
    const recorded = () =>
      phone.evaluate(
        () =>
          (
            window as unknown as {
              hangupProbe: {
                events: { kind: string; type: string; time: number; duration?: number }[];
              };
            }
          ).hangupProbe.events,
      );
    // The page is free while the sound has yet to finish.
    expect((await recorded()).map(({ kind }) => kind)).not.toContain('ended');
    await phone.waitForFunction(() =>
      (
        window as unknown as { hangupProbe: { events: { kind: string; type: string }[] } }
      ).hangupProbe.events.some((event) => event.kind === 'session' && event.type === 'auto'),
    );
    const events = await recorded();
    expect(events.map(({ kind }) => kind)).toEqual([
      'session',
      'start',
      'ended',
      'session',
      'track-stop',
      'close',
      'session',
    ]);
    expect(events.slice(0, 3).every((event) => event.type === 'playback')).toBe(true);
    expect(events[2]!.time - events[1]!.time).toBeGreaterThan(events[1]!.duration! * 1000 - 100);
    expect(events[3]!.type).toBe('play-and-record');
    expect(events[6]!.type).toBe('auto');
    expect(await status(phone)).toBeNull();
  } finally {
    for (const close of fixture.cleanup) await close();
  }
}, 25_000);

/** A synthetic microphone and a meter on the output of the call player. */
function observeCallAudio() {
  navigator.mediaDevices.getUserMedia = () => {
    const { stream } = new AudioContext().createMediaStreamDestination();
    Object.assign(window, { testMicrophone: stream });
    return Promise.resolve(stream);
  };
  // eslint-disable-next-line @typescript-eslint/unbound-method -- The wrapper passes its native receiver through call.
  const connect = AudioNode.prototype.connect as (this: AudioNode, target: AudioNode) => AudioNode;
  AudioNode.prototype.connect = function (this: AudioNode, ...args: [AudioNode]) {
    if (this instanceof AudioWorkletNode && args[0] === this.context.destination) {
      const meter = this.context.createAnalyser();
      connect.call(this, meter);
      Object.assign(window, { testSpeaker: meter });
    }
    return connect.apply(this, args);
  } as typeof AudioNode.prototype.connect;
}

/** The loudest sample the call player puts out while the model talks for a moment. */
async function speakerPeak(page: Page, live: ObservedLive) {
  live.play();
  let peak = 0;
  for (let reading = 0; reading < 20; reading++) {
    await page.waitForTimeout(50);
    const now = await page.evaluate(() => {
      const meter = (window as unknown as { testSpeaker: AnalyserNode }).testSpeaker;
      const samples = new Float32Array(meter.fftSize);
      meter.getFloatTimeDomainData(samples);
      return samples.reduce((highest, sample) => Math.max(highest, Math.abs(sample)), 0);
    });
    peak = Math.max(peak, now);
  }
  return peak;
}

function microphoneEnabled(page: Page) {
  return page.evaluate(() =>
    (window as unknown as { testMicrophone: MediaStream }).testMicrophone
      .getAudioTracks()
      .every((track) => track.enabled),
  );
}

interface HangupSound {
  /** How long the hangup sound played, once it is over. */
  seconds?: number;
  length?: number;
  context?: AudioContext;
  /** How long after its start the sound's audio context closed, in seconds. */
  closedAfter?: number;
}

/** Follows the hangup sound on the audio clock. Runs after `observeEarcons`. */
function observeHangupSound() {
  const sound: HangupSound = {};
  Object.assign(window, { hangupSound: sound });
  // eslint-disable-next-line @typescript-eslint/unbound-method -- The wrapper passes its native receiver through call.
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (when, offset, duration) {
    const context = this.context as AudioContext;
    const from = context.currentTime;
    start.call(this, when, offset, duration);
    const played = (window as unknown as { testEarcons: string[] }).testEarcons;
    if (played.at(-1) !== 'ended.wav' || sound.context) return;
    sound.context = context;
    sound.length = this.buffer!.duration;
    const started = performance.now();
    context.addEventListener('statechange', () => {
      if (context.state === 'closed') sound.closedAfter = (performance.now() - started) / 1000;
    });
    this.addEventListener('ended', () => (sound.seconds = context.currentTime - from));
  };
}

function hangupSound(page: Page) {
  return page.evaluate(() => {
    const { seconds, length, closedAfter } = (window as unknown as { hangupSound: HangupSound })
      .hangupSound;
    return { seconds, length, closedAfter };
  });
}

async function desktopPage(browser: Awaited<ReturnType<typeof chromium.launch>>, url: URL) {
  const desktop = await browser.newPage({ baseURL: url.href, ignoreHTTPSErrors: true });
  await desktop.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => {
      const { stream } = new AudioContext().createMediaStreamDestination();
      Object.assign(window, { testMicrophone: stream });
      return Promise.resolve(stream);
    };
  });
  await signIn(desktop, url);
  return desktop;
}

for (const { device, width, height } of [
  { device: 'phone', width: 390, height: 844 },
  { device: 'desktop', width: 1440, height: 900 },
]) {
  test(`a new call starts while the last sound of the one before still plays at ${width}x${height}`, async () => {
    const fixture = callFixture();
    try {
      const browser = await chromium.launch();
      fixture.cleanup.unshift(() => browser.close());
      const phone = device === 'phone';
      const page = await (phone ? phonePage : desktopPage)(browser, fixture.url);
      await page.setViewportSize({ width, height });
      await page.addInitScript(observeEarcons);
      await page.addInitScript(observeHangupSound);
      await page.reload();
      const press = (name: string, scope: Page | Locator = page) => {
        const button = scope.getByRole('button', { name, exact: true });
        return phone ? button.tap() : button.click();
      };
      const dock = banner(page);
      await press('Start conversation');
      await dock.getByText('Listening', { exact: true }).waitFor();
      const first = (await status(page))!;
      // The call sounds load beside the call. A sound that is not there yet is left out.
      await page.waitForFunction(() =>
        (window as unknown as { testDecodedEarcons: string[] }).testDecodedEarcons.includes(
          'ended.wav',
        ),
      );
      const microphone = await page.evaluateHandle(
        () => (window as unknown as { testMicrophone: MediaStream }).testMicrophone.getTracks()[0]!,
      );

      await press('End call', dock);
      await dock.waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: 'Start call', exact: true }).waitFor();
      // Nothing is captured any more. The track is released after the sound.
      expect(await microphone.evaluate((track) => track.enabled)).toBe(false);
      expect(await microphone.evaluate((track) => track.readyState)).toBe('live');
      await page.waitForFunction(
        () => !!(window as unknown as { hangupSound: HangupSound }).hangupSound.context,
      );
      await press('Start call');
      // Still sounding when the next call was asked for.
      expect((await hangupSound(page)).seconds).toBeUndefined();
      await dock.getByText('Listening', { exact: true }).waitFor();
      expect((await status(page))!.id).not.toBe(first.id);
      // A phone has one audio session, so the new call ends the old sound. A desktop plays it out.
      await page.waitForFunction(
        () =>
          (window as unknown as { hangupSound: HangupSound }).hangupSound.closedAfter !== undefined,
      );
      expect(await microphone.evaluate((track) => track.readyState)).toBe('ended');
      const sound = await hangupSound(page);
      if (phone) expect(sound.closedAfter!).toBeLessThan(sound.length! - 0.5);
      else expect(sound.seconds!).toBeGreaterThan(sound.length! - 0.1);
      await dock.getByText('Listening', { exact: true }).waitFor();
      expect(fixture.live.open).toBe(true);
      await press('End call', dock);
      await dock.waitFor({ state: 'hidden' });
    } finally {
      for (const close of fixture.cleanup) await close();
    }
  }, 30_000);
}

test('MCP call_control turns off the microphone, switches the sound and hangs up', async () => {
  const fixture = callFixture();
  try {
    const token = createToken(fixture.options, 'agent:remote');
    const control = async (action: string) =>
      (
        await rpc(
          fixture.runtime.apiUrl!,
          'tools/call',
          { name: 'call_control', arguments: { action } },
          false,
          { Authorization: `Bearer ${token}` },
        )
      ).result['structuredContent'];
    const browser = await chromium.launch();
    fixture.cleanup.unshift(() => browser.close());
    const page = await browser.newPage({ baseURL: fixture.url.href, ignoreHTTPSErrors: true });
    await page.addInitScript(observeCallAudio);
    await signIn(page, fixture.url);
    expect(await control('microphone_off')).toEqual({ accepted: false });
    await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
    const dock = banner(page);
    await dock.getByText('Listening', { exact: true }).waitFor();
    expect(await microphoneEnabled(page)).toBe(true);

    expect(await control('microphone_off')).toEqual({ accepted: true });
    await dock.getByRole('button', { name: 'Unmute microphone', exact: true }).waitFor();
    expect(await microphoneEnabled(page)).toBe(false);

    expect(await control('sound_off')).toEqual({ accepted: true });
    await dock.getByRole('button', { name: 'Turn sound on', exact: true }).waitFor();
    expect(await speakerPeak(page, fixture.live)).toBe(0);
    expect(await control('sound_on')).toEqual({ accepted: true });
    await dock.getByRole('button', { name: 'Turn sound off', exact: true }).waitFor();
    expect(await speakerPeak(page, fixture.live)).toBeGreaterThan(0.05);
    expect(await microphoneEnabled(page)).toBe(false);

    expect(await control('hang_up')).toEqual({ accepted: true });
    await page.getByRole('button', { name: 'Start call', exact: true }).waitFor();
    await page.getByText('The call ended.', { exact: true }).waitFor();
    expect(await status(page)).toBeNull();
    expect(await control('hang_up')).toEqual({ accepted: false });
  } finally {
    for (const close of fixture.cleanup) await close();
  }
}, 30_000);

test('a hang-up of the model waits until the player has finished its last words', async () => {
  const fixture = callFixture();
  try {
    const browser = await chromium.launch();
    fixture.cleanup.unshift(() => browser.close());
    const page = await browser.newPage({ baseURL: fixture.url.href, ignoreHTTPSErrors: true });
    await page.addInitScript(observeCallAudio);
    await signIn(page, fixture.url);
    await page.getByRole('button', { name: 'Start conversation', exact: true }).click();
    await banner(page).getByText('Listening', { exact: true }).waitFor();
    // Three seconds of speech, then the tool call while most of it is still queued.
    const started = Date.now();
    fixture.live.play();
    fixture.live.callTool('call_control', { action: 'hang_up' });
    await page.waitForTimeout(2500);
    expect((await status(page))?.state).toBeDefined();
    await page.getByRole('button', { name: 'Start call', exact: true }).waitFor();
    expect(Date.now() - started).toBeGreaterThanOrEqual(3900);
    expect(await status(page)).toBeNull();
  } finally {
    for (const close of fixture.cleanup) await close();
  }
}, 30_000);

test('a phone plays the voice of a WebSocket call only through a media element', async () => {
  const fixture = callFixture();
  try {
    const browser = await chromium.launch({
      args: ['--autoplay-policy=no-user-gesture-required'],
    });
    fixture.cleanup.unshift(() => browser.close());
    const context = await browser.newContext({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
      ignoreHTTPSErrors: true,
      baseURL: fixture.url.href,
      isMobile: true,
      hasTouch: true,
    });
    const page = await context.newPage();
    await page.addInitScript(observeCallAudio);
    await page.addInitScript(() => {
      // eslint-disable-next-line @typescript-eslint/unbound-method -- The wrapper passes its native receiver through call.
      const play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
        if (this.srcObject instanceof MediaStream) {
          // Measure what the element plays, not what the player hands over.
          const meter = new AudioContext();
          const analyser = meter.createAnalyser();
          meter.createMediaStreamSource(this.srcObject).connect(analyser);
          Object.assign(window, { testSpeaker: analyser, testElement: this });
        }
        return play.call(this);
      };
    });
    await signIn(page, fixture.url);
    await page.getByRole('button', { name: 'Start conversation', exact: true }).tap();
    const dock = banner(page);
    await dock.getByText('Listening', { exact: true }).waitFor();
    const playing = () =>
      page.evaluate(() => {
        const { testElement } = window as unknown as { testElement?: HTMLMediaElement };
        return testElement?.paused === false;
      });
    expect(await playing()).toBe(true);
    expect(await speakerPeak(page, fixture.live)).toBeGreaterThan(0.05);
    await page.waitForTimeout(3000);
    await dock.getByRole('button', { name: 'Turn sound off', exact: true }).tap();
    expect(await speakerPeak(page, fixture.live)).toBe(0);
    await dock.getByRole('button', { name: 'End call', exact: true }).tap();
    await page.getByRole('button', { name: 'Start call', exact: true }).waitFor();
    // The element closes with the call's audio, once the hangup sound is over.
    await page.waitForFunction(
      () => (window as unknown as { testElement?: HTMLMediaElement }).testElement?.paused === true,
    );
  } finally {
    for (const close of fixture.cleanup) await close();
  }
}, 30_000);
