import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Call, JsonValue, LiveSocketEvents, RequestId } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { client } from './live-tool-helper';
import { virtualTime } from '../unit/time';

function fixture(
  enabled: string[],
  mode = 'ask',
  prepare?: (root: string) => void,
  graceSeconds = 0,
) {
  const root = mkdtempSync(join(tmpdir(), 'ovh-builtin-approval-'));
  const cleanup: (() => void)[] = [];
  let socket!: LiveSocketEvents;
  const results = new Map<string, (response: JsonValue) => void>();
  const spoken: string[] = [];
  const time = virtualTime();
  prepare?.(root);
  writeFileSync(
    join(root, 'config.toml'),
    `config_version=1
[profile]
prompt="Test assistant"
[profile.live]
adapter="gemini-live"
[profile.live.adapters.gemini-live]
model="gemini-4-live"
transport="websocket"
[profile.approvals]
mode="${mode}"
[profile.tools]
enabled=${JSON.stringify(enabled)}
[profile.recovery]
graceSeconds=${graceSeconds}
`,
  );
  const runtime = start(
    { cwd: root, home: root, port: 0 },
    {
      liveScheduler: time.scheduler,
      liveSockets: {
        open(events) {
          socket = events;
          queueMicrotask(() => events.open());
          return {
            close() {},
            send(raw) {
              const frame = JSON.parse(raw) as {
                setup?: object;
                clientContent?: { turnComplete: boolean };
                toolResponse?: { functionResponses: { id: string; response: JsonValue }[] };
              };
              if (frame.setup) queueMicrotask(() => events.message('{"setupComplete":{}}'));
              if (frame.clientContent?.turnComplete) spoken.push(raw);
              for (const { id, response } of frame.toolResponse?.functionResponses ?? [])
                results.get(id)?.(response);
              return true;
            },
          };
        },
      },
    },
  );
  return {
    root,
    runtime,
    spoken,
    time,
    emit: (event: object) => socket.message(JSON.stringify(event)),
    answer(requestId: RequestId, optionId: string) {
      return fetch(runtime.url + 'v1/requests/answer', {
        method: 'POST',
        headers: { Origin: new URL(runtime.url).origin, 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId, outcome: 'answered', optionId }),
      });
    },
    callState(id: string, state: Call['state']) {
      const { promise, resolve } = Promise.withResolvers<Call>();
      const stop = runtime.store.subscribe((event) => {
        const call = runtime.store
          .calls(event.sessionId)
          .find(
            (entry) =>
              entry.state === state &&
              (entry.data as { providerCallId: string }).providerCallId === id,
          );
        if (call) {
          stop();
          resolve(call);
        }
      });
      return promise;
    },
    audio: () => client(runtime.url, cleanup),
    call(id: string, name: string, args: JsonValue) {
      const { promise, resolve } = Promise.withResolvers<JsonValue>();
      results.set(id, resolve);
      socket.message(JSON.stringify({ toolCall: { functionCalls: [{ id, name, args }] } }));
      return promise;
    },
    close() {
      cleanup.forEach((close) => close());
      runtime.close();
      rmSync(root, { force: true, recursive: true });
    },
  };
}

for (const { name, args } of [
  { name: 'bash', args: { command: 'touch marker.txt' } },
  { name: 'write', args: { path: 'marker.txt', text: 'fixture' } },
] as const) {
  test(`ask mode holds a live ${name} call before it writes a file`, async () => {
    const s = fixture([name]);
    try {
      await s.audio();
      const opened = Promise.withResolvers<void>();
      const stop = s.runtime.attention.subscribe(() => {
        if (s.runtime.inputs.list().length) opened.resolve();
      });
      const result = s.call('first', name, args);
      await Promise.race([opened.promise, result]);
      stop();
      expect({
        fileExists: existsSync(join(s.root, 'marker.txt')),
        requests: s.runtime.inputs.list(),
      }).toMatchObject({ fileExists: false, requests: [{ kind: 'permission' }] });
      const request = s.runtime.inputs.list()[0]!;
      expect(await result).toMatchObject({
        output: { status: 'approval_required', requestId: request.requestId },
      });
      const sessionId = s.runtime.store.events(0)[0]!.sessionId;
      s.time.advance(13_000);
      expect(s.runtime.store.calls(sessionId)).toMatchObject([{ state: 'waiting_input' }]);
      expect(s.runtime.store.events(0).some(({ type }) => type === 'tool.running')).toBe(false);
      const snapshot = await fetch(s.runtime.url + 'v1/session');
      expect(await snapshot.json()).toMatchObject({
        requests: [
          {
            id: request.requestId,
            state: 'open',
            data: { input: { details: { rawInput: args } } },
          },
        ],
      });
      const finished = s.callState('first', 'succeeded');
      expect((await s.answer(request.requestId, 'allow')).status).toBe(200);
      await finished;
      expect(existsSync(join(s.root, 'marker.txt'))).toBe(true);
      expect(s.runtime.store.record(request.requestId)).toMatchObject({
        state: 'resolved',
        data: { answer: { optionId: 'allow' } },
      });

      const secondArgs =
        name === 'bash' ? { command: 'touch denied.txt' } : { path: 'denied.txt', text: 'fixture' };
      await s.call('second', name, secondArgs);
      const denied = s.callState('second', 'denied');
      expect((await s.answer(s.runtime.inputs.list()[0]!.requestId, 'deny')).status).toBe(200);
      await denied;
      expect(existsSync(join(s.root, 'denied.txt'))).toBe(false);
      expect(s.runtime.store.events(0).filter(({ type }) => type === 'tool.running')).toHaveLength(
        1,
      );
    } finally {
      s.close();
    }
  });
}

test('voice delivers the approval and requires a readback, a new user turn and a valid option', async () => {
  const s = fixture(['edit', 'read', 'request_answer']);
  const file = join(s.root, 'marker.txt');
  writeFileSync(file, 'original');
  try {
    await s.audio();
    const { runtime } = s;
    s.emit({ serverContent: { outputTranscription: { text: 'I will ask.' } } });
    expect(
      await s.call('edit', 'edit', { path: 'marker.txt', old: 'original', replacement: 'updated' }),
    ).toMatchObject({ output: { status: 'approval_required' } });
    const { requestId } = runtime.inputs.list()[0]!;
    s.time.advance(0);
    s.emit({ serverContent: { turnComplete: true, interactionStatus: 'IDLE' } });
    s.time.advance(0);
    const answer = (id: string, option: string) =>
      s.call(id, 'request_answer', {
        request_id: requestId,
        outcome: 'answered',
        option_id: option,
        scope: null,
        text: null,
        content_json: null,
      });
    expect(await answer('early', 'allow')).toMatchObject({ output: { status: 'failed' } });
    expect(await answer('invalid', 'guessed')).toMatchObject({ output: { status: 'failed' } });
    expect(
      await s.call('read', 'read', { path: 'marker.txt', offset: 0, limit: 128 }),
    ).toMatchObject({ output: { status: 'succeeded', result: { text: 'original' } } });
    expect(s.spoken.join('\n')).toContain(requestId);
    expect(s.spoken.join('\n')).toContain('marker.txt');
    s.emit({ serverContent: { outputTranscription: { text: 'Allow editing marker.txt once?' } } });
    expect(await answer('readback-only', 'allow')).toMatchObject({ output: { status: 'failed' } });
    expect(readFileSync(file, 'utf8')).toBe('original');
    s.emit({ serverContent: { inputTranscription: { text: 'Yes, allow it once.' } } });
    const finished = s.callState('edit', 'succeeded');
    expect(await answer('confirmed', 'allow')).toMatchObject({ output: { status: 'succeeded' } });
    await finished;
    expect(readFileSync(file, 'utf8')).toBe('updated');
  } finally {
    s.close();
  }
});

test('direct calls that cannot open an interactive request deny effects in ask mode', async () => {
  const s = fixture(['write']);
  try {
    const result = await s.runtime.tools.invoke('write', { path: 'marker.txt', text: 'fixture' });
    expect(JSON.parse(result.text)).toMatchObject({
      status: 'denied',
      result: { reason: 'Tool approval requires an interactive conversation' },
    });
    expect(s.runtime.inputs.list()).toEqual([]);
    expect(existsSync(join(s.root, 'marker.txt'))).toBe(false);
  } finally {
    s.close();
  }
});

test('auto mode runs a live write without opening a request', async () => {
  const s = fixture(['write'], 'auto');
  try {
    await s.audio();
    expect(await s.call('write', 'write', { path: 'marker.txt', text: 'fixture' })).toMatchObject({
      output: { status: 'succeeded' },
    });
    expect(readFileSync(join(s.root, 'marker.txt'), 'utf8')).toBe('fixture');
    expect(s.runtime.inputs.list()).toEqual([]);
  } finally {
    s.close();
  }
});

test('pre-tool hooks can deny a live write after browser approval', async () => {
  const s = fixture(['write'], 'ask', (root) => {
    writeFileSync(
      join(root, 'hooks.toml'),
      `config_version=1\n[[pre_tool]]\ncommand=${JSON.stringify(process.execPath)}\nargs=["-e","process.exit(1)"]\n`,
    );
  });
  try {
    await s.audio();
    await s.call('write', 'write', { path: 'marker.txt', text: 'fixture' });
    const finished = s.callState('write', 'denied');
    expect((await s.answer(s.runtime.inputs.list()[0]!.requestId, 'allow')).status).toBe(200);
    await finished;
    expect(existsSync(join(s.root, 'marker.txt'))).toBe(false);
  } finally {
    s.close();
  }
});

test('provider replacement cancels an unanswered effect and expires its approval', async () => {
  const s = fixture(['write']);
  try {
    await s.audio();
    await s.call('write', 'write', { path: 'marker.txt', text: 'fixture' });
    const { requestId } = s.runtime.inputs.list()[0]!;
    const sessionId = s.runtime.store.events(0)[0]!.sessionId;
    s.runtime.store.connect(sessionId, 'provider');
    expect(s.runtime.store.calls(sessionId)).toMatchObject([{ state: 'cancelled' }]);
    expect(s.runtime.store.record(requestId)).toMatchObject({ state: 'expired' });
    expect((await s.answer(requestId, 'allow')).ok).toBe(false);
    expect(existsSync(join(s.root, 'marker.txt'))).toBe(false);
  } finally {
    s.close();
  }
});

test('a pending approval expires when the disconnected browser misses its recovery grace', async () => {
  const s = fixture(['write'], 'ask', undefined, 1);
  try {
    const audio = await s.audio();
    await s.call('write', 'write', { path: 'marker.txt', text: 'fixture' });
    const { requestId } = s.runtime.inputs.list()[0]!;
    const sessionId = s.runtime.store.events(0)[0]!.sessionId;
    audio.ws.close();
    await audio.closed;
    expect(s.runtime.store.session(sessionId).state).toBe('client_away');
    s.time.advance(999);
    expect(s.runtime.store.record(requestId)?.state).toBe('open');
    s.time.advance(1);
    expect(s.runtime.store.session(sessionId).state).toBe('detached');
    expect(s.runtime.store.record(requestId)?.state).toBe('expired');
    expect((await s.answer(requestId, 'allow')).ok).toBe(false);
    expect(existsSync(join(s.root, 'marker.txt'))).toBe(false);
  } finally {
    s.close();
  }
});

test('web fetch waits for approval before any request can leave the machine', async () => {
  const s = fixture(['web_fetch']);
  try {
    await s.audio();
    expect(await s.call('fetch', 'web_fetch', { url: 'https://example.invalid/' })).toMatchObject({
      output: { status: 'approval_required' },
    });
    const { requestId } = s.runtime.inputs.list()[0]!;
    const finished = s.callState('fetch', 'denied');
    expect((await s.answer(requestId, 'deny')).status).toBe(200);
    await finished;
    expect(s.runtime.store.events(0).some(({ type }) => type === 'tool.running')).toBe(false);
  } finally {
    s.close();
  }
});
