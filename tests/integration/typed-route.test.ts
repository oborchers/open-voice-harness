import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conversationId } from '@ovh/core';
import type {
  CallStatus,
  ConversationAttachment,
  LiveSettings,
  ModelStep,
  ModelTurn,
  TypedMessage,
} from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { client, provider } from './live-tool-helper';

function fixture(mode = 'responses', echoPending = false, readAloud = false, typedInput = 'live') {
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
typedResponseSpoken=${readAloud}
typedInput="${typedInput}"
transport="websocket"
delegation="${mode}"
[profile.dispatcher]
adapter="openai-compatible"
model="fixture"
base_url="http://127.0.0.1:1"
`,
  );
  const spoken: string[] = [];
  const voice = provider((frame, events) => {
    if (!echoPending) return;
    const content = typeof frame['content'] === 'string' ? frame['content'] : '';
    const text =
      frame['type'] === 'session.thinking.append' && content.includes('callerTyped')
        ? 'I am uploading another image.'
        : frame['type'] === 'session.commentary.append' && content.includes('Long answer')
          ? 'Long answer'
          : undefined;
    if (!text) return;
    spoken.push(text);
    events.message(
      JSON.stringify({
        type: 'session.output_transcript.delta',
        delta: text,
        start_ms: 0,
        end_ms: 100,
      }),
    );
  });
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
    spoken,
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

for (const mode of ['responses', 'client']) {
  for (const caption of ['', 'So', 'A test image for the voice chat']) {
    test(`image input with caption ${JSON.stringify(caption)} waits for its answer in ${mode} delegation`, async () => {
      const f = fixture(mode, true);
      try {
        await f.call();
        const image = (await (
          await f.request(`${f.base}/attachments`, {
            name: 'image.png',
            mediaType: 'image/png',
            data: 'YWJj',
          })
        ).json()) as ConversationAttachment;
        const before = f.voice.requests.length;
        const message = await f.submit(caption, [image.id]);
        await f.started;
        // A fake provider must receive no pending-image stimulus to echo or
        // interpret as its own upload while the text model is still working.
        const appends = () =>
          f.voice.requests
            .slice(before)
            .filter((frame) =>
              [
                'session.thinking.append',
                'session.commentary.append',
                'session.instructions.append',
              ].includes(String(frame['type'])),
            );
        expect(f.spoken).toEqual([]);
        expect(appends()).toEqual([]);
        expect(f.turns[0]?.attachments?.[0]?.data).toBe('YWJj');
        expect(String(f.turns[0]?.task)).toBe(
          caption || 'Respond to the attached external material.',
        );
        f.release();
        expect(await f.settled(message.id)).toMatchObject({
          state: 'completed',
          response: 'Long answer',
        });
        expect(f.spoken).toEqual([]);
        const thinking = appends().filter((frame) => frame['type'] === 'session.thinking.append');
        const contributions = thinking
          .filter((frame) => String(frame['content']).includes('assistantReply'))
          .map(
            (frame) =>
              JSON.parse(String(frame['content'])) as {
                assistantReply: {
                  role: string;
                  text: string;
                  replyTo: string;
                };
              },
          );
        expect(contributions).toHaveLength(1);
        expect(contributions[0]!.assistantReply.role).toBe('assistant');
        expect(contributions[0]!.assistantReply.text).toBe('Long answer');
        expect(
          JSON.parse(
            String(
              (JSON.parse(String(thinking[0]!['content'])) as { external: { text: string } })
                .external.text,
            ),
          ),
        ).toEqual({
          text: caption,
          attachments: [{ kind: 'image', name: 'image.png', mediaType: 'image/png' }],
        });
        expect(appends().some((frame) => frame['type'] === 'session.commentary.append')).toBe(
          false,
        );
        expect(JSON.stringify(appends())).not.toContain('YWJj');
        expect(JSON.stringify(appends())).not.toContain('responsePending');
        const session = f.runtime.store.events(0)[0]!.sessionId;
        const answers = f.runtime.store.conversations
          .history(session)
          .filter((entry) => entry.role === 'assistant' && entry.text === 'Long answer');
        expect(answers).toHaveLength(1);
        expect(answers[0]!.typedMessageId).toBe(message.id);
        expect(
          f.runtime.store
            .events(0)
            .filter(
              (event) =>
                event.type === 'external.input' &&
                JSON.stringify(event.data).includes('assistant') &&
                JSON.stringify(event.data).includes('notify'),
            ),
        ).toEqual([]);
      } finally {
        f.close();
      }
    });
  }
}

test('read-aloud setting is published generically and changes own answer delivery without a notice', async () => {
  const f = fixture('responses', false, true);
  try {
    await f.call();
    const settings = (await (await f.request('/v1/settings/live')).json()) as LiveSettings;
    const adapter = settings.adapters.find((value) => value.descriptor.id === 'gpt-live')!;
    expect(
      adapter.descriptor.settings.find(
        (field: { key: string }) => field.key === 'typedResponseSpoken',
      ),
    ).toMatchObject({ kind: 'boolean', writable: 'browser', default: false });
    expect(adapter.values.typedResponseSpoken).toBe(true);
    const image = (await (
      await f.request(`${f.base}/attachments`, {
        name: 'image.png',
        mediaType: 'image/png',
        data: 'YWJj',
      })
    ).json()) as ConversationAttachment;
    const first = await f.submit('Read this answer', [image.id]);
    await f.started;
    f.release();
    await f.settled(first.id);
    f.voice.receive({
      type: 'session.output_transcript.delta',
      delta: 'Long ',
      start_ms: 0,
      end_ms: 100,
    });
    f.voice.receive({
      type: 'session.output_transcript.delta',
      delta: 'answer',
      start_ms: 100,
      end_ms: 200,
    });
    const session = f.runtime.store.events(0)[0]!.sessionId;
    const answers = f.runtime.store.conversations
      .history(session)
      .filter((entry) => entry.role === 'assistant');
    expect(answers.map((entry) => entry.text)).toEqual(['Long answer']);
    expect(
      f.runtime.store.events(0).filter((event) => event.type === 'live.transcript'),
    ).toHaveLength(2);

    expect(
      f.voice.requests
        .filter((frame) => frame['type'] === 'session.commentary.append')
        .map(
          (frame) =>
            (JSON.parse(String(frame['content'])) as { assistantReply: { text: string } })
              .assistantReply.text,
        ),
    ).toEqual(['Long answer']);
    expect(
      f.voice.requests.some(
        (frame) =>
          frame['type'] === 'session.instructions.append' &&
          String(frame['content']).includes('without a sender'),
      ),
    ).toBe(true);
    const changed = await fetch(new URL('/v1/settings/live?catalog=false', f.runtime.url), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: new URL(f.runtime.url).origin },
      body: JSON.stringify({
        adapters: { 'gpt-live': { configVersion: 1, values: { typedResponseSpoken: false } } },
      }),
    });
    expect(changed.status).toBe(200);
    const before = f.voice.requests.length;
    await f.settled((await f.submit('Keep this answer silent', [image.id])).id);
    const frames = f.voice.requests.slice(before);
    expect(frames.some((frame) => frame['type'] === 'session.commentary.append')).toBe(false);
    expect(
      frames.some(
        (frame) =>
          frame['type'] === 'session.thinking.append' &&
          String(frame['content']).includes('Second answer'),
      ),
    ).toBe(true);
  } finally {
    f.close();
  }
});

test('text-model fallback keeps the caller context once when the pending request was already injected', async () => {
  const f = fixture('responses', false, false, 'text-model');
  try {
    await f.call();
    const before = f.voice.requests.length;
    const message = await f.submit('A single caller request');
    await f.started;
    f.release();
    await f.settled(message.id);
    const appends = f.voice.requests
      .slice(before)
      .filter((frame) => frame['type'] === 'session.thinking.append');
    expect(
      appends.filter((frame) => String(frame['content']).includes('A single caller request')),
    ).toHaveLength(1);
    expect(JSON.stringify(appends)).toContain(`${message.id}_voice`);
    expect(JSON.stringify(appends)).not.toContain(`${message.id}_request`);
    expect(JSON.stringify(appends)).toContain('Long answer');
  } finally {
    f.close();
  }
});
