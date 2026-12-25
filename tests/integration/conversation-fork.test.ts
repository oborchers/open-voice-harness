import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conversationId, effectiveConfig, Messages } from '@ovh/core';
import { liveInstructionMeasurement, liveStartupContextSize } from '@ovh/live';
import type { AudioWelcome, ConversationSelection } from '@ovh/core/contracts';
import { start } from '@ovh/server';
import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';
import { clock } from '../../packages/server/src/platform/runtime';
import { livePeer, sdpOffer } from '../conformance/live';

function fixture(contextLimit = 128000) {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-recording-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  const registry = liveRegistry();
  const peer = livePeer();
  const writeProfile = (store: boolean, voice = 'nuri') => {
    const settings = {
      model: 'gpt-live-1.1',
      voice,
      responsesModel: 'backend',
      contextLimit,
      options: { store },
    };
    writeFileSync(
      join(home, 'config.toml'),
      `config_version=1
[profile]
prompt="Help the caller."
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="${settings.model}"
voice="${voice}"
responsesModel="${settings.responsesModel}"
contextLimit=${settings.contextLimit}
[profile.live.adapters.gpt-live.options]
store=${store}
`,
    );
    const profile = effectiveConfig([], false).values.profile;
    profile.live = { adapter: 'gpt-live', adapters: { 'gpt-live': settings } };
    return registry.resolveLive(profile);
  };
  let selection = writeProfile(true);
  let startupSize: ReturnType<typeof liveStartupContextSize>;
  const startRuntime = () =>
    start(
      { cwd, home, port: 0 },
      {
        live: () => {
          const live = selection.create({ ...peer.ports, secret: () => () => 'test-only' });
          const connect = live.connect.bind(live);
          live.connect = (input, recording) => {
            startupSize = liveStartupContextSize('gpt-live', input, contextLimit);
            connect(input, recording);
          };
          return live;
        },
      },
    );
  let app = startRuntime();
  const id = app.store.conversations.selected(realpathSync(cwd))!;
  let key = 0;
  async function select(path: string) {
    const response = await fetch(new URL(path, app.url), {
      method: 'POST',
      headers: { 'Idempotency-Key': 'selection-' + ++key },
    });
    expect(response.status).toBe(200);
    return (await response.json()) as ConversationSelection;
  }
  return {
    id,
    peer,
    get startupSize() {
      return startupSize;
    },
    get store() {
      return app.store;
    },
    get messages() {
      return app.messages;
    },
    resume: () => app.tools.invoke('message_resume', {}),
    fresh: () => select('/v1/conversations'),
    select: () => select(`/v1/conversations/${conversationId(id)}/resume`),
    call: (selected?: ConversationSelection) => browser(app.url, selected),
    restart(store = true, voice?: string) {
      app.close();
      selection = writeProfile(store, voice);
      app = startRuntime();
    },
    close() {
      app.close();
      registry.close();
      rmSync(cwd, { force: true, recursive: true });
    },
  };
}

function browser(url: string, selection: ConversationSelection | undefined) {
  const socket = new WebSocket(
    new URL(selection?.audio.url ?? '/v1/audio', url.replace(/^http/, 'ws')),
    selection?.audio.protocol ?? 'ovh.audio.v1',
  );
  let welcome: AudioWelcome;
  let showRestoring!: () => void;
  const restoring = new Promise<void>((resolve) => {
    showRestoring = resolve;
  });
  const closed = new Promise<void>((resolve) => {
    socket.onclose = () => resolve();
  });
  const ready = new Promise<void>((resolve, reject) => {
    socket.onerror = () => reject(new Error('Audio socket failed'));
    socket.onopen = () =>
      socket.send(
        JSON.stringify({
          ...(selection?.audio.hello ?? { type: 'hello', version: 1, newStart: true }),
          capabilities: ['rtc'],
        }),
      );
    socket.onmessage = ({ data }) => {
      if (typeof data !== 'string') return;
      const frame = JSON.parse(data) as {
        type: string;
        reason?: string;
        providerGen?: number;
        playbackEpoch?: number;
      };
      if (frame.type === 'welcome') {
        welcome = frame as AudioWelcome;
      } else if (frame.type === 'connection' && frame.reason === 'restoring_conversation')
        showRestoring();
      else if (frame.type === 'connection' && frame.reason === 'provider_generation')
        welcome = { ...welcome, playbackEpoch: frame.playbackEpoch! };
      else if (frame.type === 'rtc.offer_requested')
        socket.send(
          JSON.stringify({
            type: 'webrtc_offer',
            providerGen: frame.providerGen,
            clientGen: welcome.clientGen,
            playbackEpoch: welcome.playbackEpoch,
            sdp: sdpOffer,
          }),
        );
      else if (frame.type === 'ready') resolve();
    };
  });
  return { ready, closed, restoring };
}

type Fixture = ReturnType<typeof fixture>;
const voice = (text: string) => ({ type: 'session.input_transcript.delta', delta: text });
function typed(f: Fixture, text: string) {
  f.store.transcript(f.id, { origin: 'typed', role: 'user', hearing: 'received', text });
}
function finalized(f: Fixture, id = 'provider-session') {
  f.peer.receive({
    type: 'session.closed',
    reason: 'close_requested',
    session: { id, store: true },
  });
}
async function until<T>(read: () => T | undefined): Promise<T> {
  const deadline = Date.now() + 2000;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() >= deadline) throw new Error('Timed out waiting for fixture wire message');
    await Bun.sleep(5);
  }
}
function startupAfter(f: Fixture, offset: number) {
  return until(() => f.peer.requests[offset]?.body);
}
async function firstCall(f: Fixture, usedTokens = 4000) {
  typed(f, 'Startup history');
  const first = f.call();
  const body = await startupAfter(f, 0);
  expect(JSON.stringify(body)).toContain('Startup history');
  await first.ready;
  f.peer.receive(voice('Captured before local text'));
  typed(f, 'Local gap during the call');
  f.peer.receive(voice('Captured after local text'));
  f.peer.receive({ type: 'session.usage.updated', context_window: { used_tokens: usedTokens } });
  await f.fresh();
  await first.closed;
  expect(f.peer.sent.map((text) => JSON.parse(text) as object)).toContainEqual({
    type: 'session.close',
  });
  typed(f, 'Local text while away');
}

test('a stored conversation returns with only the missing local history', async () => {
  const f = fixture();
  try {
    await firstCall(f);
    const offset = f.peer.sent.length;
    await f.select();
    // The recording is durable across an application restart.
    finalized(f);
    f.restart();
    const call = f.call();
    const started = await startupAfter(f, 1);
    expect(started).not.toHaveProperty('session.input');
    expect(f.peer.requests[1]?.url).toBe(
      'https://api.openai.com/v1/live/sessions/provider-session/fork',
    );
    expect(started).toMatchObject({
      session: { store: true, delegation: { type: 'responses' } },
      transport: { type: 'webrtc', sdp: sdpOffer },
    });
    const appended = await until(() =>
      f.peer.sent
        .slice(offset)
        .map((data) => JSON.parse(data) as { type: string; content: string; event_id: string })
        .find(({ type }) => type === 'session.thinking.append'),
    );
    const { external } = JSON.parse(appended.content) as { external: { text: string } };
    expect(JSON.parse(external.text)).toMatchObject({
      saved_history: [
        { role: 'user', text: 'Local gap during the call' },
        { role: 'user', text: 'Local text while away' },
      ],
    });
    await call.ready;
    f.peer.receive({ type: 'session.thinking.appended', client_event_id: appended.event_id });
    await f.fresh();
    await call.closed;
    finalized(f, 'provider-child');
    const recording = await f.store.conversations.recording(f.id);
    expect(recording).toMatchObject({ id: 'provider-child', missing: [] });
    expect(recording!.contextTokens).toBeGreaterThan(4000);
  } finally {
    f.close();
  }
});

test('a rejected fork uses the full local startup', async () => {
  const f = fixture();
  try {
    await firstCall(f);
    finalized(f);
    f.peer.rejectFork();
    const call = f.call(await f.select());
    const wire = JSON.stringify(await startupAfter(f, 2));
    for (const text of ['Startup history', 'Captured before local text', 'Local text while away'])
      expect(wire).toContain(text);
    await call.ready;
  } finally {
    f.close();
  }
});

test('switching away during finalization never starts a fork for the abandoned call', async () => {
  const f = fixture();
  try {
    await firstCall(f);
    const pending = f.call(await f.select());
    await pending.restoring;
    await f.fresh();
    await pending.closed;
    finalized(f);
    await Promise.resolve();
    expect(f.peer.sockets).toHaveLength(1);
    // A fork starts over HTTP before its sideband opens, so no request may follow the first.
    expect(f.peer.requests).toHaveLength(1);
  } finally {
    f.close();
  }
});

test('WebRTC uses the checkpoint usage before attempting to append history to the child', async () => {
  // The window holds the instructions and tool declarations of a start, but nothing is left in it
  // once the checkpoint usage is counted.
  const window = 11000;
  const used = window - 1;
  const f = fixture(window);
  try {
    await firstCall(f, used);
    finalized(f);
    expect(await f.store.conversations.recording(f.id)).toMatchObject({ contextTokens: used });
    const offset = f.peer.sent.length;
    const starts = f.peer.requests.length;
    const call = f.call(await f.select());
    await startupAfter(f, starts);
    const fallback = await startupAfter(f, starts + 1);
    expect(fallback).toHaveProperty('session.input');
    expect(
      f.peer.sent.slice(offset).every((part) => !part.includes('session.thinking.append')),
    ).toBe(true);
    await call.ready;
  } finally {
    f.close();
  }
});

test('WebRTC respects storage disabled by the provider even if the request enabled it', async () => {
  const f = fixture();
  try {
    f.peer.disableRecording();
    await firstCall(f);
    finalized(f);
    expect(f.store.conversations.recording(f.id)).toBeUndefined();
    const call = f.call(await f.select());
    const body = await startupAfter(f, 1);
    expect(body).toHaveProperty('session.input');
    expect(f.peer.requests.every(({ url }) => !url.endsWith('/fork'))).toBe(true);
    await call.ready;
  } finally {
    f.close();
  }
});

test('the fork appends the prefix that the provider never received at the previous startup', async () => {
  const window = 10600;
  const probe = fixture(window);
  let startup: NonNullable<typeof probe.startupSize>;
  try {
    const call = probe.call();
    await startupAfter(probe, 0);
    await call.ready;
    startup = probe.startupSize!;
  } finally {
    probe.close();
  }
  const { size } = liveInstructionMeasurement('gpt-live');
  // Exceed measured history capacity, while reserving most of the fork window
  // for its inherited checkpoint and the quote metadata around the missing prefix.
  const historyBudget = startup.limit - startup.used + Math.floor(window / 4);
  const chunk = 'older chunk ';
  const history = chunk.repeat(Math.ceil(historyBudget / size(chunk))) + 'last saved part';
  const f = fixture(window);
  try {
    typed(f, history);
    f.store.transcript(f.id, {
      role: 'agent',
      origin: 'agent',
      hearing: 'uncertain',
      text: 'Task result',
    });
    const first = f.call();
    const body = (await startupAfter(f, 0)) as {
      session: { input: { role: string; content: [{ text: string }] }[] };
    };
    const retained = body.session.input.find(({ role }) => role === 'user')!.content[0].text;
    expect(JSON.stringify(body)).toContain('empty recent window proves nothing about earlier work');
    expect(retained.length).toBeLessThan(history.length);
    expect(history.endsWith(retained)).toBe(true);
    await first.ready;
    f.peer.receive({ type: 'session.usage.updated', context_window: { used_tokens: 1000 } });
    await f.fresh();
    await first.closed;
    finalized(f);
    const offset = f.peer.sent.length;
    const starts = f.peer.requests.length;
    const call = f.call(await f.select());
    await startupAfter(f, starts);
    await call.ready;
    const text = f.peer.sent
      .slice(offset)
      .map((part) => JSON.parse(part) as { type: string; content: string })
      .filter(({ type }) => type === 'session.thinking.append')
      .map(({ content }) => {
        return (JSON.parse(content) as { external: { text: string } }).external.text;
      })
      .join('');
    const appended = JSON.parse(text) as { saved_history: { role: string; text: string }[] };
    expect(appended.saved_history[0]).toEqual({
      role: 'user',
      text: history.slice(0, -retained.length),
    });
  } finally {
    f.close();
  }
});

for (const accepted of [true, false]) {
  test(`stored GPT-Live context ${accepted ? 'can fork after confirmed' : 'falls back after uncertain'} call-only delivery`, async () => {
    const f = fixture();
    try {
      typed(f, 'Earlier caller words.');
      const first = f.call();
      await startupAfter(f, 0);
      await first.ready;
      const marker = 'Available only during this call.';
      const notice = f.messages.notify({
        sender: 'External program',
        text: marker,
        priority: 'silent',
        idempotency_key: 'call-only',
        only_if_active: true,
      });
      await f.resume();
      const append = await until(() =>
        f.peer.sent
          .map((text) => JSON.parse(text) as { type: string; event_id: string; content?: string })
          .find(
            ({ type, content }) => type === 'session.thinking.append' && content?.includes(marker),
          ),
      );
      if (accepted)
        f.peer.receive({ type: 'session.thinking.appended', client_event_id: append.event_id });
      await f.fresh();
      await first.closed;
      finalized(f);
      const recording = await f.store.conversations.recording(f.id);
      if (accepted) expect(recording?.id).toBe('provider-session');
      else expect(recording).toBeUndefined();

      const offset = f.peer.sent.length;
      const starts = f.peer.requests.length;
      const next = f.call(await f.select());
      const started = await startupAfter(f, starts);
      if (accepted) {
        expect(started).not.toHaveProperty('session.input');
      } else {
        expect(JSON.stringify(started)).toContain('Earlier caller words.');
        expect(JSON.stringify(started)).not.toContain(marker);
        expect(f.messages.get(notice.message.id)).toMatchObject({
          message: { state: 'queued' },
          details: { callEnded: true },
        });
      }
      await next.ready;
      if (!accepted) expect(JSON.stringify(f.peer.sent.slice(offset))).not.toContain(marker);
    } finally {
      f.close();
    }
  });
}

test('GPT-Live rebuilds locally when a finalized recording can contain an expired notice', async () => {
  let now = Date.now();
  const controlled = spyOn(clock, 'now').mockImplementation(() => new Date(now).toISOString());
  const f = fixture();
  try {
    typed(f, 'Earlier caller words.');
    const first = f.call();
    await startupAfter(f, 0);
    await first.ready;
    const marker = 'Office before the deadline.';
    // A message without routing is delivered to the running call at once.
    const unrouted = { ...f.messages.ports };
    delete unrouted.route;
    const notice = new Messages(unrouted).notify({
      sender: 'External program',
      text: marker,
      priority: 'silent',
      expires_in: 1,
    });
    const append = await until(() =>
      f.peer.sent
        .map((text) => JSON.parse(text) as { type: string; event_id: string; content?: string })
        .find(
          ({ type, content }) => type === 'session.thinking.append' && content?.includes(marker),
        ),
    );
    f.peer.receive({ type: 'session.thinking.appended', client_event_id: append.event_id });
    expect(f.messages.get(notice.message.id).message.state).toBe('accepted');
    await f.fresh();
    await first.closed;
    finalized(f);
    expect((await f.store.conversations.recording(f.id))?.id).toBe('provider-session');

    now += 1000;
    const starts = f.peer.requests.length;
    const next = f.call(await f.select());
    const started = await startupAfter(f, starts);
    expect(JSON.stringify(started)).toContain('Earlier caller words.');
    expect(JSON.stringify(started)).not.toContain(marker);
    expect(started).toHaveProperty('session.input');
    await next.ready;
    expect(f.messages.get(notice.message.id)).toMatchObject({
      validity: 'expired',
      message: { state: 'accepted' },
      attempts: [{ state: 'accepted' }],
    });
  } finally {
    f.close();
    controlled.mockRestore();
  }
});

for (const reason of ['off', 'voice changed', 'unconfirmed'] as const) {
  test(`WebRTC starts locally with a recording ${reason}`, async () => {
    const f = fixture();
    try {
      await firstCall(f);
      if (reason === 'unconfirmed') f.peer.sockets[0]!.events.closed();
      else finalized(f);
      await f.select();
      f.restart(reason !== 'off', reason === 'voice changed' ? 'marin' : undefined);
      const starts = f.peer.requests.length;
      const call = f.call();
      const body = await startupAfter(f, starts);
      expect(JSON.stringify(body)).toContain('Captured after local text');
      expect(f.peer.requests.at(-1)?.url).toBe('https://api.openai.com/v1/live/sessions');
      await call.ready;
    } finally {
      f.close();
    }
  });
}
