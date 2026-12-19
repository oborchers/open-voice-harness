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

function fixture(mode = 'responses', echoPending = false, typedInput = 'live', legacySetting = '') {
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
${legacySetting}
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
    ).toHaveLength(2);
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
      ).toHaveLength(replacement ? 1 : 0);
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
        expect(f.spoken).toEqual(['Long answer']);
        const thinking = appends().filter((frame) => frame['type'] === 'session.thinking.append');
        const contributions = appends()
          .filter((frame) => frame['type'] === 'session.commentary.append')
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
        expect(appends().some((frame) => frame['type'] === 'session.commentary.append')).toBe(true);
        expect(JSON.stringify(appends())).not.toContain('YWJj');
        expect(JSON.stringify(appends())).not.toContain('responsePending');
        const session = f.runtime.store.events(0)[0]!.sessionId;
        const answers = f.runtime.store.conversations
          .history(session)
          .filter((entry) => entry.role === 'assistant' && entry.text === 'Long answer');
        expect(answers).toHaveLength(2);
        expect(answers.map((entry) => entry.origin)).toEqual(['typed', 'voice']);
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

for (const legacy of ['', 'typedResponseSpoken=false', 'typedResponseSpoken=true']) {
  test(`own image answer always requests a short response with legacy config ${JSON.stringify(legacy)}`, async () => {
    const f = fixture('responses', false, 'live', legacy);
    try {
      await f.call();
      const settings = (await (await f.request('/v1/settings/live')).json()) as LiveSettings;
      const adapter = settings.adapters.find((value) => value.descriptor.id === 'gpt-live')!;
      expect(adapter.descriptor.settings.some((field) => field.key === legacy.split('=')[0])).toBe(
        false,
      );
      if (legacy) expect(Object.keys(adapter.values)).not.toContain(legacy.split('=')[0]);
      const image = (await (
        await f.request(`${f.base}/attachments`, {
          name: 'image.png',
          mediaType: 'image/png',
          data: 'YWJj',
        })
      ).json()) as ConversationAttachment;
      const first = await f.submit('What is in this image?', [image.id]);
      await f.started;
      f.release();
      await f.settled(first.id);
      for (const [delta, start_ms, end_ms] of [
        ['Long ', 0, 100],
        ['answer', 100, 200],
      ] as const) {
        f.voice.receive({ type: 'session.output_transcript.delta', delta, start_ms, end_ms });
        const history = f.runtime.store.conversations.history(
          f.runtime.store.events(0)[0]!.sessionId,
        );
        expect(history.at(-1)).toMatchObject({ origin: 'voice', text: delta });
      }
      const session = f.runtime.store.events(0)[0]!.sessionId;
      const answers = () =>
        f.runtime.store.conversations
          .history(session)
          .filter((entry) => entry.role === 'assistant');
      expect(
        answers()
          .filter((entry) => entry.origin === 'typed')
          .map((entry) => entry.text),
      ).toEqual(['Long answer']);
      expect(
        answers()
          .filter((entry) => entry.origin === 'voice')
          .map((entry) => entry.text),
      ).toEqual(['Long ', 'answer']);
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
      const instruction = f.voice.requests.find(
        (frame) =>
          frame['type'] === 'session.instructions.append' &&
          String(frame['content']).includes('latest assistantReply'),
      );
      expect(instruction).toBeDefined();
      expect(String(instruction!['content'])).toContain('in your own words');
      expect(String(instruction!['content'])).toContain(
        'Do not read it verbatim or announce it as a message.',
      );
      expect(String(instruction!['content'])).toContain('without a sender');
      expect(f.runtime.messages.list()).toEqual([]);
      f.voice.receive({
        type: 'session.output_transcript.delta',
        delta: 'A brief response.',
        start_ms: 200,
        end_ms: 300,
      });
      expect(answers().map((entry) => entry.text)).toEqual([
        'Long answer',
        'Long ',
        'answer',
        'A brief response.',
      ]);
    } finally {
      f.close();
    }
  });
}

test('text-model fallback keeps the caller context once when the pending request was already injected', async () => {
  const f = fixture('responses', false, 'text-model');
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
    expect(JSON.stringify(f.voice.requests.slice(before))).toContain('Long answer');
  } finally {
    f.close();
  }
});
