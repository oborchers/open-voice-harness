import { expect, test } from 'bun:test';
import { CursorExpired, effectiveConfig, Tokens } from '@ovh/core';
import { api } from '../../packages/server/src/ingress/api';
import { eventStream } from '../../packages/server/src/ingress/events';
import { connectEvents } from '../../apps/web/platform/events';
import { harness } from './helpers';

const settle = async () => {
  for (let i = 0; i < 80; i++) await Promise.resolve();
};

test('browser reconnect replays a mid-sequence gap exactly once and then streams live session events', async () => {
  const { store, db } = harness();
  const session = store.resume('/project');
  const foreign = store.create('/other');
  const route = api({
    resolveLive: () => ({ transport: 'websocket' }),
    store,
    tokens: new Tokens(db, { hash: (value) => value }),
    sessionId: session.id,
    config: effectiveConfig([], false),
    origins: new Set(['http://localhost']),
    openapi: {},
  });
  let retry: (() => void) | undefined;
  const cursors: string[] = [];
  const seen: number[] = [];
  let first = true;
  let source: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const fetcher = (async (path: string, init: RequestInit) => {
    const request = new Request(`http://localhost${path}`, {
      ...init,
      headers: { Host: 'localhost', ...init.headers },
    });
    if (path === '/v1/session') return route(request);
    cursors.push(request.headers.get('last-event-id')!);
    const response = await route(request);
    if (!first) return response;
    first = false;
    source = response.body!.getReader();
    // Cut the transport after the first event, retaining the server's committed log.
    return new Response(
      new ReadableStream({
        async start(controller) {
          controller.enqueue((await source!.read()).value!);
          store.recordEvent(session.id, 'live.transcript', { text: 'first', role: 'user' });
          controller.enqueue((await source!.read()).value!);
          controller.close();
          await source!.cancel();
        },
      }),
    );
  }) as unknown as typeof fetch;
  const disconnect = connectEvents(
    {
      snapshot(snapshot) {
        expect(snapshot.session.id).toBe(session.id);
      },
      event(event) {
        seen.push(event.seq);
      },
      reload() {
        throw new Error('Unexpected reload');
      },
    },
    {
      fetch: fetcher,
      after(_milliseconds, work) {
        retry = work;
        return () => {
          retry = undefined;
        };
      },
    },
  );
  await settle();
  const initial = seen[0]!;
  store.recordEvent(foreign.id, 'live.transcript', { text: 'private' });
  store.recordEvent(session.id, 'live.transcript', { text: 'gap' });
  const gap = store.watermark();
  retry!();
  await settle();
  store.recordEvent(session.id, 'live.transcript', { text: 'live' });
  await settle();
  expect(seen).toEqual([initial, gap, store.watermark()]);
  expect(cursors).toEqual([String(initial - 1), String(initial)]);
  disconnect();
  store.close();
});

test('replay limit counts only own session events and permits exactly the limit', async () => {
  const { store } = harness();
  const session = store.resume('/project');
  const after = store.watermark();
  const foreign = store.create('/foreign');
  for (let i = 0; i < 4; i++) store.recordEvent(foreign.id, 'private', { secret: 'other' });
  store.recordEvent(session.id, 'update', { text: 'own' });
  const response = eventStream(store, after, new AbortController().signal, {
    limit: 1,
    sessionId: session.id,
  });
  const reader = response.body!.getReader();
  await reader.read();
  const frame = new TextDecoder().decode((await reader.read()).value);
  expect(frame).toContain('own');
  expect(frame).not.toContain('other');
  await reader.cancel();
  store.recordEvent(session.id, 'update', {});
  expect(() =>
    eventStream(store, after, new AbortController().signal, { limit: 1, sessionId: session.id }),
  ).toThrow(CursorExpired);
  store.close();
});

test('browser retains cursor across duplicates, chunk boundaries, errors, empty frames and reload', async () => {
  const { store } = harness();
  const session = store.resume('/project');
  const snapshot = store.snapshot(session.id);
  store.recordEvent(session.id, 'live.transcript', { text: 'hello' });
  const event = store.events(snapshot.watermark)[0]!;
  let call = 0;
  let retry: (() => void) | undefined;
  const seen: number[] = [];
  let reloads = 0;
  const fetcher = (async () => {
    await Promise.resolve();
    call++;
    if (call === 1) return Response.json(snapshot);
    if (call === 2) throw new Error('offline');
    if (call === 4) return new Response(null, { status: 410 });
    const wire = `: connected\n\ndata: ${JSON.stringify(event)}\n\ndata: ${JSON.stringify(event)}\n\ndata: ${JSON.stringify({ ...event, sessionId: 'foreign' })}\n\n`;
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(wire.slice(0, 40)));
          controller.enqueue(new TextEncoder().encode(wire.slice(40)));
          controller.close();
        },
      }),
    );
  }) as unknown as typeof fetch;
  const disconnect = connectEvents(
    {
      snapshot() {},
      event(value) {
        seen.push(value.seq);
      },
      reload() {
        reloads++;
      },
    },
    {
      fetch: fetcher,
      after(_milliseconds, work) {
        retry = work;
        return () => {};
      },
    },
  );
  await settle();
  retry!();
  await settle();
  expect(seen).toEqual([event.seq]);
  retry!();
  await settle();
  expect(reloads).toBe(1);
  disconnect();
  store.close();
});

test('closing while snapshot is pending does not publish or reconnect', async () => {
  let finish: (value: Response) => void = () => {};
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const close = connectEvents(
    {
      snapshot() {
        throw new Error('closed');
      },
      event() {},
      reload() {},
    },
    {
      fetch: (() => pending) as unknown as typeof fetch,
      after() {
        throw new Error('closed retry');
      },
    },
  );
  close();
  finish(Response.json({}));
  await settle();
});

test('browser retries failed snapshots and bad event responses and cancels an outstanding retry', async () => {
  const { store } = harness();
  const session = store.resume('/project');
  let calls = 0;
  let retry = () => {};
  let cancelled = 0;
  const close = connectEvents(
    { snapshot() {}, event() {}, reload() {} },
    {
      fetch: (async () => {
        await Promise.resolve();
        calls++;
        if (calls === 1) return new Response(null, { status: 503 });
        if (calls === 2) return Response.json(store.snapshot(session.id));
        return new Response(null, { status: 500 });
      }) as unknown as typeof fetch,
      after(_milliseconds, work) {
        retry = work;
        return () => {
          cancelled++;
        };
      },
    },
  );
  await settle();
  retry();
  await settle();
  expect(calls).toBe(3);
  close();
  expect(cancelled).toBe(1);
  store.close();
});

test('default browser retry is cancelled when the page closes after a network failure', async () => {
  // The unit network guard fails the default fetch, exercising the real retry cleanup.
  const close = connectEvents({ snapshot() {}, event() {}, reload() {} });
  await settle();
  close();
});

test('bearer and unauthenticated streams enforce the replay limit and recover through a snapshot', async () => {
  for (const bearer of [false, true]) {
    const { store, db } = harness();
    const session = store.resume('/project');
    const tokens = new Tokens(db, { hash: (value) => value });
    const token = 'synthetic'.repeat(8);
    tokens.register(token, 'test-agent');
    const route = api({
      resolveLive: () => ({ transport: 'websocket' }),
      store,
      tokens,
      sessionId: session.id,
      origins: new Set(['http://localhost']),
      openapi: {},
      config: effectiveConfig(
        [
          {
            name: 'test',
            value: {
              config_version: 1,
              auth: { mode: bearer ? 'token' : 'none' },
              profile: { event_replay_limit: 1 },
            },
          },
        ],
        false,
      ),
    });
    store.recordEvent(session.id, 'first', {});
    store.recordEvent(session.id, 'second', {});
    const headers = { Host: 'localhost', ...(bearer ? { Authorization: `Bearer ${token}` } : {}) };
    const response = await route(new Request('http://localhost/v1/events?after=0', { headers }));
    expect(response.status).toBe(410);
    expect(await response.json()).toEqual({
      error:
        'Event replay limit exceeded; GET /v1/session for a new snapshot, then reconnect with its watermark',
    });
    const snapshot = await route(new Request('http://localhost/v1/session', { headers }));
    const { watermark } = (await snapshot.json()) as { watermark: number };
    const foreign = store.create('/foreign');
    const replay = await route(
      new Request('http://localhost/v1/events', {
        headers: { ...headers, 'Last-Event-ID': String(watermark) },
      }),
    );
    expect(replay.status).toBe(200);
    const reader = replay.body!.getReader();
    await reader.read();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(foreign.id);
    const created = await route(
      new Request('http://localhost/v1/conversations', {
        method: 'POST',
        headers: { ...headers, 'Idempotency-Key': 'new-session' },
      }),
    );
    expect(created.status).toBe(200);
    const next = (await created.json()) as { conversation: { sessionId: string } };
    expect(next.conversation.sessionId).not.toBe(session.id);
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(
      next.conversation.sessionId,
    );
    await reader.cancel();
    store.close();
  }
});

test('browser stops on auth or cursor rejection and backs off transient failures up to thirty seconds', async () => {
  for (const status of [400, 401, 403, 410]) {
    let signIns = 0;
    let reloads = 0;
    connectEvents(
      {
        snapshot() {},
        event() {},
        signIn() {
          signIns++;
        },
        reload() {
          reloads++;
        },
      },
      {
        fetch: (() => Promise.resolve(new Response(null, { status }))) as unknown as typeof fetch,
        after() {
          throw new Error('terminal status must not retry');
        },
      },
    );
    await settle();
    expect(signIns).toBe(status === 401 || status === 403 ? 1 : 0);
    expect(reloads).toBe(status === 400 || status === 410 ? 1 : 0);
  }
  let retry = () => {};
  const delays: number[] = [];
  const close = connectEvents(
    { snapshot() {}, event() {}, reload() {} },
    {
      fetch: (() => Promise.reject(new Error('offline'))) as unknown as typeof fetch,
      after(milliseconds, work) {
        delays.push(milliseconds);
        retry = work;
        return () => {};
      },
    },
  );
  await settle();
  for (let i = 0; i < 7; i++) {
    retry();
    await settle();
  }
  expect(delays).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
  close();
});

test('authentication rejection on reconnect stops the event stream and shows sign-in', async () => {
  const { store } = harness();
  const session = store.resume('/project');
  let calls = 0;
  let signIns = 0;
  connectEvents(
    {
      snapshot() {},
      event() {},
      signIn() {
        signIns++;
      },
      reload() {
        throw new Error('not a cursor failure');
      },
    },
    {
      fetch: (() => {
        calls++;
        return Promise.resolve(
          calls === 1
            ? Response.json(store.snapshot(session.id))
            : new Response(null, { status: 401 }),
        );
      }) as unknown as typeof fetch,
      after() {
        throw new Error('authentication failure must not retry');
      },
    },
  );
  await settle();
  expect(calls).toBe(2);
  expect(signIns).toBe(1);
  store.close();
});

test('new global connections start live without a cursor even when backlog exceeds the limit', async () => {
  for (const bearer of [false, true]) {
    const { store, db } = harness();
    const session = store.resume('/project');
    const tokens = new Tokens(db, { hash: (value) => value });
    const token = 'synthetic'.repeat(8);
    tokens.register(token, 'test-agent');
    const config = effectiveConfig([], false);
    config.values.auth.mode = bearer ? 'token' : 'none';
    config.values.profile.event_replay_limit = 1;
    store.recordEvent(session.id, 'old', {});
    store.recordEvent(session.id, 'old', {});
    const route = api({
      resolveLive: () => ({ transport: 'websocket' }),
      store,
      tokens,
      sessionId: session.id,
      config,
      origins: new Set(['http://localhost']),
      openapi: {},
    });
    const headers = { Host: 'localhost', ...(bearer ? { Authorization: `Bearer ${token}` } : {}) };
    const response = await route(new Request('http://localhost/v1/events', { headers }));
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(': connected\n\n');
    const other = store.create('/foreign');
    const frame = new TextDecoder().decode((await reader.read()).value);
    expect(frame).toContain(other.id);
    expect(frame).not.toContain('event: old\n');
    await reader.cancel();
    const expired = await route(
      new Request('http://localhost/v1/events', {
        headers: { ...headers, 'Last-Event-ID': '0' },
      }),
    );
    expect(expired.status).toBe(410);
    store.close();
  }
});
