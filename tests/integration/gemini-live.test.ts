import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestRuntime as start } from '../fixtures/runtime';
import { syntheticOffer } from '../fixtures/voice-offer';
import { conversationId } from '@ovh/core';
import type {
  AudioWelcome,
  ConversationAttachment,
  LiveAdapterPorts,
  LiveSettings,
  LiveSocketEvents,
  LiveSocketFactory,
  ModelHttp,
  ModelTurn,
  TypedMessage,
  TypedMessageId,
} from '@ovh/core/contracts';
import { liveHttp } from '../../packages/server/src/platform/provider';
import { virtualTime } from '../unit/time';
import { client, geminiPeer } from './live-tool-helper';

const api = 'https://generativelanguage.googleapis.com/v1beta';
const exampleProfile = () => readFileSync('examples/gemini-live/profile.toml', 'utf8');

async function until(condition: () => boolean): Promise<void> {
  for (let tries = 0; !condition() && tries < 400; tries++) await Bun.sleep(5);
  expect(condition()).toBe(true);
}
function nextMessage(ws: WebSocket, match: (value: unknown) => boolean): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.removeEventListener('message', listener);
      reject(new Error('Local Gemini message timeout'));
    }, 2000);
    function listener(event: MessageEvent) {
      const value: unknown = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
      if (!match(value)) return;
      clearTimeout(timer);
      ws.removeEventListener('message', listener);
      resolve(value);
    }
    ws.addEventListener('message', listener);
  });
}
function isType(value: unknown, type: string): boolean {
  return typeof value === 'object' && value !== null && 'type' in value && value.type === type;
}
async function post(url: string, key: string, body: object): Promise<Response> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Idempotency-Key': key },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  return response;
}
function terminalMessage(store: ReturnType<typeof start>['store'], id: TypedMessageId) {
  const current = store.typed.get(id);
  if (current && !['queued', 'running'].includes(current.state)) return Promise.resolve(current);
  return new Promise<TypedMessage>((resolve) => {
    const unsubscribe = store.subscribe((event) => {
      if (event.type !== 'conversation.message') return;
      const message = event.data as unknown as TypedMessage;
      if (message.id !== id || ['queued', 'running'].includes(message.state)) return;
      unsubscribe();
      resolve(message);
    });
  });
}

/** Google's HTTP side on a local server, reached through the real request code. */
function httpServer(peer: ReturnType<typeof geminiPeer>) {
  const requests: { path: string; key: string | null; body: Record<string, unknown> }[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      const body = (await request.json()) as Record<string, unknown>;
      requests.push({ path: pathname, key: request.headers.get('x-goog-api-key'), body });
      const reply = await peer.factory.http({
        url: api + pathname,
        authorization: { header: 'x-goog-api-key', secret: () => '' },
        body,
      });
      return Response.json(await reply.json());
    },
  });
  const http: LiveAdapterPorts['http'] = (request) =>
    liveHttp({ ...request, url: request.url.replace(api, server.url.origin) });
  return { server, requests, http };
}

/** Control sockets the server opens. Each test answers them itself. */
function controlSockets(reply: (type: string, attempt: number) => object | undefined) {
  const sockets: { sent: Record<string, unknown>[]; events: LiveSocketEvents }[] = [];
  const factory: LiveSocketFactory = {
    open(events) {
      const socket = { sent: [] as Record<string, unknown>[], events };
      const attempt = sockets.push(socket);
      queueMicrotask(() => events.open());
      return {
        send(raw) {
          const frame = JSON.parse(raw) as { event_type: string };
          socket.sent.push(frame);
          const answer = reply(frame.event_type, attempt);
          if (answer) queueMicrotask(() => events.message(JSON.stringify(answer)));
          return true;
        },
        close() {},
      };
    },
  };
  return { factory, sockets };
}
const released = (type: string) => ({
  event_type: type === 'interaction.connect' ? 'interaction.connected' : 'interaction.cancelled',
});

test('Gemini example profile creates the interaction with the API key and runs a repeated call once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-gemini-'));
  const home = join(root, 'home');
  mkdirSync(home);
  const profile = exampleProfile().replace(
    '[profile.live.adapters.gemini-live]',
    '[profile.live.adapters.gemini-live]\nmaxCostUsd = 1',
  );
  writeFileSync(join(home, 'config.toml'), profile);
  const peer = geminiPeer();
  const google = httpServer(peer);
  const control = controlSockets(released);
  let reads = 0;
  const cleanup: (() => void)[] = [];
  const textTurns: ModelTurn[] = [];
  const runtime = start(
    { cwd: root, home, port: 0 },
    {
      textModel: {
        turn(input) {
          textTurns.push(input);
          return Promise.resolve({ text: 'Datei gelesen.', toolCalls: [], finish: 'stop' });
        },
      },
      liveSockets: control.factory,
      liveHttp: google.http,
      secrets: {
        registry: new Map([
          [
            'env',
            {
              get: (name: string) => {
                reads++;
                return Promise.resolve(
                  name === 'GEMINI_API_KEY' ? 'fixture-gemini-key' : undefined,
                );
              },
              set: () => Promise.resolve(),
            },
          ],
        ]),
      },
    },
  );
  try {
    const settings = (await (
      await fetch(new URL('/v1/settings/live', runtime.url))
    ).json()) as LiveSettings;
    expect(settings.selected).toBe('gemini-live');
    expect(
      settings.adapters
        .filter(({ selectable }) => selectable)
        .map(({ descriptor }) => descriptor.id),
    ).toEqual(['fake', 'gemini-live']);
    const id = runtime.store.events(0)[0]!.sessionId;
    const conversation = new URL(`/v1/conversations/${conversationId(id)}/`, runtime.url);
    const messages = new URL('messages', conversation).href;
    const offline = (await (
      await post(messages, 'offline', { text: 'Antworte nach dem Auflegen.' })
    ).json()) as TypedMessage;
    expect(await terminalMessage(runtime.store, offline.id)).toMatchObject({
      state: 'completed',
      response: 'Datei gelesen.',
    });
    expect(google.requests).toEqual([]);
    expect(textTurns.splice(0)).toHaveLength(1);
    reads = 0;
    const connection = await client(runtime.url, cleanup);
    expect(reads).toBeGreaterThan(0);
    expect(google.requests.map(({ path, key }) => ({ path, key }))).toEqual([
      { path: '/interactions', key: 'fixture-gemini-key' },
      { path: '/interactions/interaction-1:webrtc', key: 'fixture-gemini-key' },
    ]);
    expect(google.requests[1]!.body).toEqual({ offer_sdp: syntheticOffer });
    const body = google.requests[0]!.body;
    expect(body).toMatchObject({
      model: 'gemini-live-1',
      store: false,
      generation_config: {
        speech_config: [{ voice: 'Kore', language: 'de-DE' }],
        audio_config: {
          start_of_speech_sensitivity: 'low',
          end_of_speech_sensitivity: 'high',
          prefix_padding_ms: 100,
          silence_duration_ms: 300,
        },
      },
      input_mode: 'silent',
      tools: expect.arrayContaining([
        expect.objectContaining({ type: 'function', name: 'status' }),
      ]) as unknown,
    });
    expect(body['system_instruction']).toContain('Speak in the language "de-DE".');
    expect(JSON.stringify(body['input'])).toContain('Antworte nach dem Auflegen.');
    expect(JSON.stringify(body)).not.toContain('fixture-gemini-key');
    expect(
      runtime.store.events(0).find(({ type }) => type === 'provider.opened')?.data,
    ).toMatchObject({
      modalities: { input: ['audio', 'text'], output: ['audio'] },
    });

    const input = { text: 'Hallo per Tastatur' };
    const typed = (await (await post(messages, 'keyboard', input)).json()) as TypedMessage;
    await until(() => peer.inputs().length > 0);
    expect(await (await fetch(`${messages}/${typed.id}`)).json()).toMatchObject({
      id: typed.id,
      state: 'delivered',
    });
    const typedAt = expect.stringContaining('The caller typed this message on ') as string;
    expect(peer.inputs()).toEqual([{ mode: undefined, texts: [typedAt, input.text] }]);
    expect(textTurns).toHaveLength(0);
    expect((await (await post(messages, 'keyboard', input)).json()) as TypedMessage).toMatchObject({
      id: typed.id,
      state: 'delivered',
    });
    expect(runtime.store.conversations.history(id).slice(-1)).toMatchObject([
      { role: 'user', text: input.text, origin: 'typed', typedMessageId: typed.id },
    ]);
    peer.answer('Hallo zurück.');
    const spoken = () =>
      runtime.store.conversations.history(id).filter((entry) => entry.responseId === 'gemini_1_0');
    await until(() => spoken().length > 0);
    expect(spoken()).toMatchObject([{ role: 'assistant', text: 'Hallo zurück.' }]);

    // Gemini repeats a forwarded call under a new ID. It runs once and both IDs get the result.
    const first = peer.result('list-typed');
    const second = peer.result('list-again');
    peer.call(
      { id: 'list-typed', name: 'agent_list', args: {} },
      { id: 'list-again', name: 'agent_list', args: {} },
    );
    expect(await first).toMatchObject({ name: 'agent_list', is_error: false });
    expect((await second).response).toEqual((await first).response);
    const third = peer.result('list-late');
    peer.call({ id: 'list-late', name: 'agent_list', args: {} });
    expect((await third).response).toEqual((await first).response);
    expect(runtime.store.calls(id)).toHaveLength(1);

    const change = nextMessage(
      connection.ws,
      (value) =>
        isType(value, 'connection') &&
        (value as { reason: string }).reason === 'provider_generation',
    );
    peer.emit({ event_type: 'output.interrupted' });
    const generation = (await change) as AudioWelcome;
    expect(generation.playbackEpoch).toBe(runtime.store.snapshot(id).session.playbackEpoch);
    const transcript = nextMessage(connection.ws, (value) => isType(value, 'transcript'));
    peer.input('Hallo Hörtest');
    expect(await transcript).toMatchObject({ role: 'user', text: 'Hallo Hörtest' });

    peer.status('in_progress');
    const upload = { name: 'photo.png', mediaType: 'image/png', data: btoa('image') };
    const attachment = (await (
      await post(new URL('attachments', conversation).href, 'upload', upload)
    ).json()) as ConversationAttachment;
    const before = peer.frames.length;
    const withFile = (await (
      await post(messages, 'image', { text: 'Was ist auf dem Bild?', attachments: [attachment.id] })
    ).json()) as TypedMessage;
    expect(await (await fetch(`${messages}/${withFile.id}`)).json()).toMatchObject({
      state: 'completed',
      response: 'Datei gelesen.',
    });
    expect(textTurns.map((turn) => turn.attachments)).toMatchObject([
      [{ attachment: { id: attachment.id, kind: 'image' }, data: upload.data }],
    ]);
    // The answer waits for the end of the current output.
    expect(peer.inputs(before)).toEqual([]);
    const sent = nextMessage(connection.ws, (value) => isType(value, 'injectSent'));
    peer.status('idle');
    expect(await sent).toMatchObject({ mode: 'spoken', ids: [`${withFile.id}_answer`] });
    await until(() => peer.inputs(before).length > 0);
    const batches = peer.inputs(before);
    expect(batches).toHaveLength(1);
    expect(batches[0]?.mode).toBe('queue');
    expect(JSON.parse(batches[0]!.texts[1]!)).toMatchObject({
      assistantReply: { role: 'assistant', text: 'Datei gelesen.' },
    });
    expect(JSON.stringify(batches)).not.toContain('responsePending');
    expect(JSON.stringify(batches)).not.toContain('notify');
    peer.status('in_progress', { total_tokens: 100000, total_output_tokens: 100000 });
    await connection.closed;
    expect(runtime.store.events(0).some((e) => e.type === 'live.sessionLimit')).toBe(true);
    expect(runtime.store.events(0).some((e) => e.type === 'live.outputInterrupted')).toBe(true);
    expect(google.requests).toHaveLength(2);
    expect(JSON.stringify(runtime.store.events(0))).not.toContain('fixture-gemini-key');
  } finally {
    cleanup.forEach((close) => close());
    runtime.close();
    await google.server.stop(true);
    rmSync(root, { recursive: true, force: true });
  }
});

test('typed Gemini input queues through slow startup and reconnect, and is interrupted on explicit hangup', async () => {
  const time = virtualTime();
  const root = mkdtempSync(join(tmpdir(), 'ovh-gemini-typed-ready-'));
  const profile = exampleProfile().replace('language = "de-DE"\n', 'conversation_titles = false\n');
  writeFileSync(join(root, 'config.toml'), profile);
  const peer = geminiPeer();
  let gate = Promise.withResolvers<void>();
  const http: LiveAdapterPorts['http'] = async (request) => {
    const response = await peer.factory.http(request);
    if (request.url.endsWith(':webrtc')) await gate.promise;
    return response;
  };
  const sockets = { ...peer.factory, http };
  const textRequests: string[] = [];
  const textModelHttp: ModelHttp = (url) => {
    textRequests.push(url instanceof Request ? url.url : url.toString());
    const content = { role: 'model', parts: [{ text: 'Text answer' }] };
    return Promise.resolve(
      new Response(
        `data: ${JSON.stringify({ candidates: [{ content, finishReason: 'STOP' }] })}\n\n`,
        { headers: { 'Content-Type': 'text/event-stream' } },
      ),
    );
  };
  const runtime = start(
    { cwd: root, home: root, port: 0 },
    { liveScheduler: time.scheduler, liveSockets: sockets, textModelHttp },
  );
  const cleanup: (() => void)[] = [];
  // The words of the caller, without the line that says when they were typed.
  const typed = () =>
    peer
      .inputs()
      .flatMap(({ mode, texts }) => (mode ? [] : texts))
      .filter((text) => !text.startsWith('The caller typed this message on '));
  try {
    const session = runtime.store.events(0)[0]!.sessionId;
    const messages = new URL(`/v1/conversations/${conversationId(session)}/messages`, runtime.url);
    const outside = (await (
      await post(messages.href, 'outside-call', { text: 'Text ohne Anruf' })
    ).json()) as TypedMessage;
    expect((await terminalMessage(runtime.store, outside.id)).state).toBe('completed');
    expect(
      await (await fetch(new URL('/v1/settings/live?catalog=false', runtime.url))).json(),
    ).toMatchObject({ typedInput: { direct: true, model: 'gemini-helium', selectable: true } });
    const call = client(runtime.url, cleanup);
    await until(() => peer.exchanges.length === 1);
    expect(JSON.stringify(peer.frames[0]!.setup)).not.toContain('"language"');
    const input = 'Sende nach Verbindungsaufbau';
    const waiting = (await (
      await post(messages.href, 'wait', { text: input })
    ).json()) as TypedMessage;
    expect(runtime.store.typed.get(waiting.id)?.state).toBe('queued');
    time.advance(15000);
    expect(runtime.store.typed.get(waiting.id)?.state).toBe('queued');
    expect(typed()).toEqual([]);
    const delivered = terminalMessage(runtime.store, waiting.id);
    gate.resolve();
    const { ws } = await call;
    expect((await delivered).state).toBe('delivered');
    await until(() => typed().length === 1);
    const requestCount = peer.frames.filter(({ setup }) => setup).length;
    expect(
      await (await fetch(new URL('/v1/settings/live?catalog=false', runtime.url))).json(),
    ).toMatchObject({
      callReasoning: { model: 'gemini-live-1', usesVoiceModel: true },
    });
    expect(peer.frames.filter(({ setup }) => setup)).toHaveLength(requestCount);
    const upload = new URL('attachments', new URL('./', messages));
    const image = (await (
      await post(upload.href, 'image', { name: 'photo.png', mediaType: 'image/png', data: 'YWJj' })
    ).json()) as ConversationAttachment;
    const withImage = (await (
      await post(messages.href, 'image-turn', { text: '', attachments: [image.id] })
    ).json()) as TypedMessage;
    expect((await terminalMessage(runtime.store, withImage.id)).state).toBe('completed');
    expect(textRequests).toHaveLength(2);
    expect(textRequests[1]).toContain('generativelanguage.googleapis.com');

    // Google drains the server: a new peer takes over the same interaction.
    gate = Promise.withResolvers<void>();
    peer.emit({ event_type: 'interaction.requires_reconnection' });
    await until(() => peer.exchanges.length === 2);
    expect(peer.frames.some(({ event_type }) => event_type === 'interaction.disconnect')).toBe(
      true,
    );
    const duringRenewal = 'Sende nach Wiederaufnahme';
    const waitingForRenewal = (await (
      await post(messages.href, 'renewal', { text: duringRenewal })
    ).json()) as TypedMessage;
    expect(runtime.store.typed.get(waitingForRenewal.id)?.state).toBe('queued');
    const deliveredAfterRenewal = terminalMessage(runtime.store, waitingForRenewal.id);
    gate.resolve();
    expect((await deliveredAfterRenewal).state).toBe('delivered');
    await until(() => typed().length === 2);
    expect(peer.exchanges).toEqual(['interaction-1', 'interaction-1']);
    expect(peer.frames.filter(({ setup }) => setup)).toHaveLength(1);

    // The session fails: a new interaction replaces it.
    gate = Promise.withResolvers<void>();
    peer.input('Weiter.');
    peer.status('failed');
    await until(() => {
      time.advance(1000);
      return peer.exchanges.length === 3;
    });
    expect(peer.exchanges[2]).toBe('interaction-2');
    const retry = 'Neu verbinden';
    const queued = (await (
      await post(messages.href, 'reconnect', { text: retry })
    ).json()) as TypedMessage;
    expect(runtime.store.typed.get(queued.id)?.state).toBe('queued');
    const retried = terminalMessage(runtime.store, queued.id);
    gate.resolve();
    expect((await retried).state).toBe('delivered');
    await until(() => typed().length === 3);

    gate = Promise.withResolvers<void>();
    peer.input('Noch einmal.');
    peer.status('failed');
    await until(() => {
      time.advance(1000);
      return peer.exchanges.length === 4;
    });
    const canceled = (await (
      await post(messages.href, 'cancel', { text: 'Einzeln abbrechen' })
    ).json()) as TypedMessage;
    const interrupted = await post(`${messages.href}/${canceled.id}/cancel`, 'interrupt', {});
    expect(await interrupted.json()).toMatchObject({ state: 'interrupted' });
    const stillWaiting = (await (
      await post(messages.href, 'hangup', { text: 'Nie zugestellt' })
    ).json()) as TypedMessage;
    const ended = terminalMessage(runtime.store, stillWaiting.id);
    ws.send(JSON.stringify({ type: 'finish' }));
    expect(await ended).toMatchObject({
      state: 'interrupted',
      error: 'The voice connection ended before this message could be delivered.',
    });
    expect(typed()).toEqual([input, duringRenewal, retry]);
  } finally {
    gate.resolve();
    cleanup.forEach((close) => close());
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 10000);

test('a page that disappears has its interaction canceled over the control socket', async () => {
  const time = virtualTime();
  const root = mkdtempSync(join(tmpdir(), 'ovh-gemini-page-loss-'));
  writeFileSync(join(root, 'config.toml'), exampleProfile());
  const peer = geminiPeer();
  // Google still counts the lost page as connected, twice, before it lets the server in.
  const control = controlSockets((type, attempt) =>
    attempt < 3
      ? {
          event_type: 'error',
          error: { message: 'another client is already connected', code: 'invalid_request' },
        }
      : released(type),
  );
  const runtime = start(
    { cwd: root, home: root, port: 0 },
    {
      liveScheduler: time.scheduler,
      liveSockets: control.factory,
      liveHttp: peer.factory.http,
    },
  );
  const cleanup: (() => void)[] = [];
  try {
    const connection = await client(runtime.url, cleanup);
    expect(control.sockets).toEqual([]);
    // A closing tab says that it leaves. The server waits for a reload, then ends the call.
    connection.ws.send(JSON.stringify({ type: 'leaving' }));
    connection.ws.close();
    await connection.closed;
    await until(() => {
      time.advance(1000);
      return control.sockets.length === 3 && control.sockets[2]!.sent.length === 2;
    });
    const connect = { event_type: 'interaction.connect', id: 'interaction-1' };
    expect(control.sockets.map(({ sent }) => sent)).toEqual([
      [connect],
      [connect],
      [connect, { event_type: 'interaction.cancel' }],
    ]);
    time.advance(60000);
    expect(control.sockets).toHaveLength(3);
    expect(peer.frames.filter(({ setup }) => setup)).toHaveLength(1);
  } finally {
    cleanup.forEach((close) => close());
    runtime.close();
    rmSync(root, { recursive: true, force: true });
  }
});

for (const limit of ['time_limit', 'cost_limit'] as const) {
  test(`Gemini limits after a provider switch and a new conversation: ${limit}`, async () => {
    const time = virtualTime();
    const root = mkdtempSync(join(tmpdir(), 'ovh-gemini-budget-'));
    writeFileSync(
      join(root, 'config.toml'),
      exampleProfile()
        .replace(
          '[profile.live.adapters.gemini-live]',
          '[profile.live.adapters.gemini-live]\nmaxSessionSeconds = 600\nmaxCostUsd = 1',
        )
        .replace('[profile.idle]', '[profile.idle]\nsafetyCloseAfterSeconds = 900'),
    );
    const peer = geminiPeer();
    const interactions = () => peer.frames.filter(({ setup }) => setup).length;
    const runtime = start(
      { cwd: root, home: root, port: 0 },
      { liveScheduler: time.scheduler, liveSockets: peer.factory },
    );
    const cleanup: (() => void)[] = [];
    const settings = async (value: object) => {
      const response = await fetch(new URL('/v1/settings/live', runtime.url), {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: new URL(runtime.url).origin,
          'Idempotency-Key': 'gemini-new',
        },
        body: JSON.stringify(value),
      });
      expect(response.status).toBe(200);
    };
    const usage = () => runtime.store.events(0).filter((event) => event.type === 'live.usage');
    try {
      const first = await client(runtime.url, cleanup);
      peer.status('in_progress', { total_tokens: 100000, total_input_tokens: 100000 });
      await until(() => usage().length === 1);
      time.advance(300000);
      first.ws.send(JSON.stringify({ type: 'finish' }));
      await first.closed;
      // A settings change forces replaceableLive.refresh() to construct another adapter.
      await settings({ adapter: 'fake' });
      const offline = await client(runtime.url, cleanup);
      offline.ws.send(JSON.stringify({ type: 'finish' }));
      await offline.closed;
      await settings({ adapter: 'gemini-live' });
      const response = await fetch(new URL('/v1/conversations', runtime.url), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: new URL(runtime.url).origin,
          'Idempotency-Key': 'gemini-new',
        },
        body: '{}',
      });
      expect(response.status).toBe(200);
      const next = await client(runtime.url, cleanup);
      if (limit === 'time_limit') time.advance(600000);
      else peer.status('in_progress', { total_tokens: 60000, total_output_tokens: 60000 });
      await next.closed;
      expect(interactions()).toBe(2);
      expect(
        runtime.store
          .events(0)
          .some(
            (event) =>
              event.type === 'live.sessionLimit' &&
              (event.data as { reason: string }).reason === limit,
          ),
      ).toBe(true);
      if (limit === 'cost_limit') {
        expect(usage().at(-1)!.data).toMatchObject({
          outputTokens: 60000,
          pricingGap: 'token_pricing_incomplete',
        });
        expect(usage().at(-1)!.data).not.toHaveProperty('estimatedUsd');
        expect(usage().at(-1)!.data).not.toHaveProperty('limitEstimateUsd');
      }
    } finally {
      cleanup.forEach((close) => close());
      runtime.close();
      rmSync(root, { force: true, recursive: true });
    }
  });
}

test.each([false, true])(
  'replacing a failed Gemini session requires recent speech: %s',
  async (active) => {
    const root = mkdtempSync(join(tmpdir(), 'ovh-gemini-recovery-'));
    writeFileSync(join(root, 'config.toml'), exampleProfile());
    const peer = geminiPeer();
    const runtime = start({ cwd: root, home: root, port: 0 }, { liveSockets: peer.factory });
    const cleanup: (() => void)[] = [];
    try {
      const { closed } = await client(runtime.url, cleanup);
      if (active) {
        peer.input('Recent speech');
        peer.status('idle');
      }
      peer.status('failed');
      if (active) await until(() => peer.exchanges.length === 2);
      else await closed;
      expect(peer.frames.filter(({ setup }) => setup)).toHaveLength(active ? 2 : 1);
    } finally {
      cleanup.forEach((close) => close());
      runtime.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
