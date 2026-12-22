import { expect, test } from 'bun:test';
import { CursorExpired, effectiveConfig, Tokens } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import { api } from '../../packages/server/src/ingress/api';
import { eventStream } from '../../packages/server/src/ingress/events';
import { connectEvents } from '../../apps/web/platform/events';
import { harness } from './helpers';

/** The watch for a silent stream, which these tests leave alone. */
const quietMs = 35_000;
const settle = async () => {
  for (let i = 0; i < 80; i++) await Promise.resolve();
};

test('browser reconnect replays a mid-sequence gap exactly once and then streams live session events', async () => {
  const { store, db, ids } = harness();
  const session = store.resume('/project');
  const foreign = store.create('/other');
  const route = api({
    resolveLive: () => ({ transport: 'websocket' }),
    store,
    tokens: new Tokens(db, { hash: (value) => value }, ids),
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
      after(milliseconds, work) {
        if (milliseconds === quietMs) return () => {};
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
    if (call === 4) return new Response(null, { status: 400 });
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
      after(milliseconds, work) {
        if (milliseconds === quietMs) return () => {};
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
      after(milliseconds) {
        if (milliseconds === quietMs) return () => {};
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
      after(milliseconds, work) {
        if (milliseconds === quietMs) return () => {};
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

test('an expired event position takes a new snapshot instead of asking for a reload', async () => {
  const snapshots: number[] = [];
  const flags: boolean[] = [];
  const delays: number[] = [];
  const retries: (() => void)[] = [];
  let reconnects = 0;
  let reload = 0;
  let streams = 0;
  const requests: string[] = [];
  const close = connectEvents(
    {
      snapshot: (value, recovered) => {
        snapshots.push(value.watermark);
        flags.push(recovered === true);
      },
      reconnected: () => reconnects++,
      event() {},
      reload: () => reload++,
    },
    {
      fetch: (async (path: string, init?: RequestInit) => {
        await Promise.resolve();
        const last = (init?.headers as Record<string, string> | undefined)?.['Last-Event-ID'];
        requests.push(`${path} ${last ?? ''}`.trim());
        if (path === '/v1/session')
          return Response.json({ session: { id: 'mine' }, watermark: 10 + snapshots.length });
        // The first stream opens and ends. The next two reconnects find the position expired.
        return ++streams > 1 && streams < 4
          ? new Response(null, { status: 410 })
          : new Response(': connected\n\n');
      }) as unknown as typeof fetch,
      after(milliseconds, work) {
        if (milliseconds === quietMs) return () => {};
        delays.push(milliseconds);
        retries.push(work);
        return () => {};
      },
    },
  );
  await settle();
  expect(requests).toEqual(['/v1/session', '/v1/events 10']);
  retries.shift()!();
  await settle();
  // The first 410 does not loop: no further request is made until the retry fires.
  expect(requests.slice(2)).toEqual(['/v1/events 10']);
  expect(reconnects).toBe(0);
  retries.shift()!();
  await settle();
  expect(requests.slice(3)).toEqual(['/v1/session', '/v1/events 11']);
  retries.shift()!();
  await settle();
  expect(requests.slice(5)).toEqual(['/v1/session', '/v1/events 12']);
  expect(snapshots).toEqual([10, 11, 12]);
  // Only a snapshot that replaces an expired position is marked as recovered.
  expect(flags).toEqual([false, true, true]);
  // A stream opened after a fresh snapshot is not a reconnect with a kept cursor.
  expect(reconnects).toBe(0);
  expect(delays.slice(0, 3)).toEqual([1000, 2000, 4000]);
  expect(reload).toBe(0);
  close();
});

function scopedReplay(bearer: boolean) {
  const { store, db, ids } = harness();
  const session = store.resume('/project');
  const tokens = new Tokens(db, { hash: (value) => value }, ids);
  const token = 'synthetic'.repeat(8);
  const owner = tokens.register(token, 'test-agent');
  const config = effectiveConfig([], false);
  config.values.auth.mode = bearer ? 'token' : 'none';
  config.values.profile.event_replay_limit = 1;
  const route = api({
    resolveLive: () => ({ transport: 'websocket' }),
    store,
    tokens,
    config,
    sessionId: session.id,
    origins: new Set(['http://localhost']),
    openapi: {},
  });
  const request = (path: string, last?: number) =>
    route(
      new Request('http://localhost' + path, {
        headers: {
          Host: 'localhost',
          ...(bearer ? { Authorization: `Bearer ${token}` } : {}),
          ...(last === undefined ? {} : { 'Last-Event-ID': String(last) }),
        },
      }),
    );
  function record(text: string) {
    const id = parseId('msg', ids.next('msg'));
    store.putRecord({
      id,
      sessionId: session.id,
      state: 'queued',
      data: { principal: `token:${owner}`, type: 'notify', text },
    });
    return id;
  }
  return { store, request, record, session };
}

test('replay limits count only visible events and a reconnect can recover at the current watermark', async () => {
  for (const bearer of [false, true]) {
    const { store, request, record, session } = scopedReplay(bearer);
    const start = store.watermark();
    store.recordEvent(store.create('/foreign').id, 'private', {});
    const first = record('first');
    // A personal inbox invalidation is an additional visible operator event.
    const exactStart = bearer ? start : store.watermark() - 1;
    const exact = await request('/v1/events', exactStart);
    expect(exact.status).toBe(200);
    const reader = exact.body!.getReader();
    await reader.read();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(
      bearer ? first : 'inbox.changed',
    );
    await reader.cancel();
    record('second');
    const response = await request('/v1/events', start);
    expect(response.status).toBe(410);
    const snapshot = await request('/v1/session');
    expect(snapshot.status).toBe(bearer ? 403 : 200);
    const watermark = bearer
      ? undefined
      : ((await snapshot.json()) as { watermark: number }).watermark;
    const replay = await request('/v1/events', watermark);
    expect(replay.status).toBe(200);
    const current = replay.body!.getReader();
    await current.read();
    store.recordEvent(session.id, 'private', {});
    const live = record('live');
    const expected = bearer ? live : 'event: private';
    expect(new TextDecoder().decode((await current.read()).value)).toContain(expected);
    await current.cancel();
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
        after(milliseconds) {
          if (milliseconds === quietMs) return () => {};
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
        if (milliseconds === quietMs) return () => {};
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
      after(milliseconds) {
        if (milliseconds === quietMs) return () => {};
        throw new Error('authentication failure must not retry');
      },
    },
  );
  await settle();
  expect(calls).toBe(2);
  expect(signIns).toBe(1);
  store.close();
});

test('a stream without a cursor starts live even when visible backlog exceeds the limit', async () => {
  for (const bearer of [false, true]) {
    const { store, request, record } = scopedReplay(bearer);
    record('older');
    record('old');
    const response = await request('/v1/events');
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(': connected\n\n');
    const id = record('new');
    const frame = new TextDecoder().decode((await reader.read()).value);
    expect(frame).toContain(id);
    expect(frame).not.toContain('older');
    await reader.cancel();
    expect((await request('/v1/events', 0)).status).toBe(410);
    store.close();
  }
});
