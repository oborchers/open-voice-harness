import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conversationId } from '@ovh/core';
import type {
  CallStatus,
  ConversationAttachment,
  ModelStep,
  ModelTurn,
  TypedMessage,
} from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { client, provider } from './live-tool-helper';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ovh-typed-route-'));
  const home = join(root, 'home');
  mkdirSync(home);
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
prompt="Fixture"
[profile.strings]
typed_live_reply="Reply aloud to the caller's typed request."
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
voice="nuri"
responsesModel="test-backend"
transport="websocket"
delegation="responses"
[profile.dispatcher]
adapter="openai-compatible"
model="fixture"
base_url="http://127.0.0.1:1"
`,
  );
  const voice = provider();
  const blocked = Promise.withResolvers<ModelStep>();
  const started = Promise.withResolvers<void>();
  const turns: ModelTurn[] = [];
  const runtime = start(
    { cwd: root, home, port: 0 },
    {
      liveSockets: voice.factory,
      textModel: {
        turn(input) {
          turns.push(structuredClone(input));
          if (turns.length === 1) {
            started.resolve();
            return blocked.promise;
          }
          return Promise.resolve({ text: 'Second answer', toolCalls: [], finish: 'stop' });
        },
      },
    },
  );
  const cleanup: (() => void)[] = [];
  const session = runtime.store.events(0)[0]!.sessionId;
  const base = `/v1/conversations/${conversationId(session)}`;
  const request = (path: string, body?: unknown, key: string = crypto.randomUUID()) =>
    fetch(new URL(path, runtime.url), {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return {
    runtime,
    voice,
    turns,
    base,
    request,
    started: started.promise,
    release: () => blocked.resolve({ text: 'Long answer', toolCalls: [], finish: 'stop' }),
    call: () => client(runtime.url, cleanup),
    async endCall() {
      const status = (await (await request('/v1/call')).json()) as CallStatus;
      expect((await request(`/v1/call/${status.call!.id}/end`, {})).status).toBe(200);
    },
    async submit(text: string, attachments?: string[], key?: string) {
      const response = await request(
        `${base}/messages`,
        { text, ...(attachments ? { attachments } : {}) },
        key,
      );
      expect(response.status).toBe(200);
      return (await response.json()) as TypedMessage;
    },
    async settled(id: TypedMessage['id']) {
      const current = () => runtime.store.typed.get(id)!;
      if (['queued', 'running'].includes(current().state)) {
        await new Promise<void>((resolve) => {
          const stop = runtime.store.subscribe((event) => {
            if (
              event.type === 'conversation.message' &&
              !['queued', 'running'].includes(current().state)
            ) {
              stop();
              resolve();
            }
          });
        });
      }
      return current();
    },
    close() {
      cleanup.forEach((close) => close());
      runtime.close();
      rmSync(root, { force: true, recursive: true });
    },
  };
}

test('a queued text-model request keeps its accepted route when a call starts behind a long answer', async () => {
  const f = fixture();
  try {
    await f.submit('Long answer');
    await f.started;
    const queued = await f.submit('Second request', undefined, 'stable-route');
    expect(queued.state).toBe('queued');
    await f.call();
    expect((await f.submit('Second request', undefined, 'stable-route')).id).toBe(queued.id);
    f.release();
    expect(await f.settled(queued.id)).toMatchObject({
      state: 'completed',
      response: 'Second answer',
    });
    expect(f.turns.map((turn) => String(turn.task))).toEqual(['Long answer', 'Second request']);
    expect(
      f.voice.requests.filter((frame) => frame['type'] === 'session.instructions.append'),
    ).toHaveLength(0);
  } finally {
    f.close();
  }
});

for (const replacement of [false, true]) {
  test(`queued Live text is interrupted when its accepting call ends${replacement ? ', even if a new call starts' : ''}`, async () => {
    const f = fixture();
    try {
      await f.call();
      const image = (await (
        await f.request(`${f.base}/attachments`, {
          name: 'image.png',
          mediaType: 'image/png',
          data: 'YWJj',
        })
      ).json()) as ConversationAttachment;
      await f.submit('Long answer', [image.id]);
      await f.started;
      const queued = await f.submit('Second request', undefined, 'stable-route');
      expect(queued.state).toBe('queued');
      await f.endCall();
      if (replacement) await f.call();
      expect((await f.submit('Second request', undefined, 'stable-route')).id).toBe(queued.id);
      f.release();
      expect(await f.settled(queued.id)).toMatchObject({
        state: 'interrupted',
        error: 'The voice connection ended before this message could be delivered.',
      });
      expect(f.turns).toHaveLength(1);
      expect(
        f.voice.requests.filter((frame) => frame['type'] === 'session.instructions.append'),
      ).toHaveLength(0);
    } finally {
      f.close();
    }
  });
}
