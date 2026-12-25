import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startTestRuntime as start } from '../fixtures/runtime';
import { conversationId } from '@ovh/core';
import type { ConversationAttachment, ModelTurn, TypedMessage } from '@ovh/core/contracts';
import { fitsAppend } from '../../packages/live/src/gpt-injection';
import { typedHandoffNote } from '../../packages/live/src/protocol';
import { client, provider } from './live-tool-helper';
import { virtualTime } from '../unit/time';

const replyInstruction = "Reply aloud to the caller's typed request.";

for (const { mode, reply } of [
  { mode: 'responses', reply: replyInstruction },
  { mode: 'client', reply: replyInstruction },
  { mode: 'client', reply: '' },
]) {
  test(`GPT-Live ${mode} routes text to ${reply ? 'the live backchannel' : 'the text backend with an empty live reply'} and images to the text backend`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'ovh-typed-live-'));
    const home = join(root, 'home');
    mkdirSync(home);
    writeFileSync(
      join(home, 'config.toml'),
      `config_version=1
[profile]
prompt="Fixture"
[profile.strings]
typed_live_reply=${JSON.stringify(reply)}
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
voice = "nuri"
responsesModel = "test-backend"
delegation = "${mode}"
[profile.dispatcher]
adapter="openai-compatible"
model="fixture"
base_url="http://127.0.0.1:1"
`,
    );
    // The backend answers each run at once, so that no run keeps the call busy.
    const peer = provider((frame, events) => {
      if (frame['type'] !== 'response.create') return;
      queueMicrotask(() => {
        for (const type of ['response.created', 'response.completed'])
          events.message(
            JSON.stringify({
              type: 'response.event',
              delegation_id: 'typed',
              event: { type, response: { id: 'typed-response' } },
            }),
          );
      });
    });
    const time = virtualTime();
    const inputs: ModelTurn[] = [];
    const runtime = start(
      { cwd: root, home, port: 0 },
      {
        liveSockets: peer.factory,
        liveScheduler: time.scheduler,
        textModel: {
          turn(input) {
            inputs.push(input);
            return Promise.resolve({
              text: 'I received your typed test and image.',
              toolCalls: [],
              finish: 'stop',
            });
          },
        },
      },
    );
    const cleanup: (() => void)[] = [];
    try {
      await client(runtime.url, cleanup);
      expect(runtime.live.capabilities.imageInput).toBe(false);
      const session = runtime.store.events(0)[0]!.sessionId;
      const base = `/v1/conversations/${conversationId(session)}`;
      const request = (path: string, value: unknown) =>
        fetch(new URL(path, runtime.url), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': crypto.randomUUID(),
          },
          body: JSON.stringify(value),
        });
      const state = (id: TypedMessage['id'], expected: TypedMessage['state']) =>
        new Promise<void>((resolve) => {
          if (runtime.store.typed.get(id)?.state === expected) return resolve();
          const off = runtime.store.subscribe((event) => {
            if (
              event.type === 'conversation.message' &&
              runtime.store.typed.get(id)?.state === expected
            ) {
              off();
              resolve();
            }
          });
        });
      const image = (await (
        await request(`${base}/attachments`, {
          name: 'image.png',
          mediaType: 'image/png',
          data: btoa('backend-only-binary'),
        })
      ).json()) as ConversationAttachment;
      const accepted = (await (
        await request(`${base}/messages`, {
          text: 'Can you see my test? ' + 'ä 🎤 "引用". '.repeat(350),
          attachments: [image.id],
        })
      ).json()) as TypedMessage;
      await state(accepted.id, 'completed');
      const thinking = peer.requests.filter((value) => value['type'] === 'session.thinking.append');
      const commentary = peer.requests.filter(
        (value) => value['type'] === 'session.commentary.append',
      );
      expect(commentary.length).toBeGreaterThan(0);
      expect(JSON.stringify(commentary)).toContain('I received your typed test and image.');
      expect(
        [...thinking, ...commentary].every((value) => fitsAppend(String(value['content']))),
      ).toBe(true);

      peer.receive({
        type: 'session.output_transcript.delta',
        delta: 'The story continues',
        start_ms: 1000,
        end_ms: 1200,
      });
      const before = peer.requests.length;
      const direct = (await (
        await request(`${base}/messages`, { text: 'Can you hear this typed question?' })
      ).json()) as TypedMessage;
      if (!reply) {
        await state(direct.id, 'completed');
        expect(inputs).toHaveLength(2);
        expect(String(inputs[1]!.task)).toBe('Can you hear this typed question?');
        return;
      }
      expect(runtime.store.typed.get(direct.id)?.state).toBe('sent');
      const append = peer.requests
        .slice(before)
        .find((event) => event['type'] === 'session.thinking.append')!;
      expect(append['delegation_id']).toBeNull();
      expect(String(append['content'])).toContain('Can you hear this typed question?');
      expect(String(append['content'])).not.toContain(reply);
      const instruction = peer.requests
        .slice(before)
        .find((event) => event['type'] === 'session.instructions.append')!;
      expect(instruction).toMatchObject({ delegation_id: null });
      expect(String(instruction['content'])).toEndWith(
        mode === 'responses' ? typedHandoffNote : reply,
      );
      const backend = peer.requests
        .slice(before)
        .filter((event) => String(event['type']).startsWith('response.'));
      expect(backend.map((event) => event['type'])).toEqual(
        mode === 'responses' ? ['response.item.create', 'response.create'] : [],
      );
      if (mode === 'responses')
        expect(backend[0]).toMatchObject({
          item: { role: 'user', content: [{ type: 'input_text' }] },
        });
      expect(String(instruction['content'])).not.toContain('Can you hear this typed question?');
      peer.receive({ type: 'session.output_audio.delta', delta: btoa('4\u0012'.repeat(480)) });
      peer.receive({
        type: 'session.output_transcript.delta',
        delta: ' for another minute.',
        start_ms: 1200,
        end_ms: 1300,
      });
      expect(runtime.store.typed.get(direct.id)?.state).toBe('sent');
      expect(runtime.live.immediateWork).toBe(true);
      peer.receive({
        type: 'session.thinking.appended',
        client_event_id: append['event_id'],
        end_ms: 600,
      });
      expect(runtime.store.typed.get(direct.id)?.state).toBe('sent');
      const sentFrames = peer.requests.length;
      const unconfirmed = (await (
        await request(`${base}/messages`, { text: 'Can you hear me again?' })
      ).json()) as TypedMessage;
      expect(runtime.store.typed.get(unconfirmed.id)?.state).toBe('queued');
      expect(peer.requests).toHaveLength(sentFrames);
      peer.receive({
        type: 'session.instructions.appended',
        client_event_id: instruction['event_id'],
        end_ms: 650,
      });
      expect(runtime.store.typed.get(direct.id)?.state).toBe('delivered');
      await state(unconfirmed.id, 'sent');
      await Bun.sleep(0);
      expect(runtime.live.immediateWork).toBe(true);
      const rejectedInstruction = peer.requests.at(-1)!;
      peer.receive({
        type: 'error',
        error: {
          type: 'invalid_request_error',
          client_event_id: rejectedInstruction['event_id'],
        },
      });
      expect(runtime.store.typed.get(unconfirmed.id)?.state).toBe('interrupted');
      expect(runtime.live.immediateWork).toBe(false);
      const missingReceipt = (await (
        await request(`${base}/messages`, { text: 'Is anybody there?' })
      ).json()) as TypedMessage;
      const lateText = peer.requests.at(-2)!;
      const lateInstruction = peer.requests.at(-1)!;
      expect(runtime.store.typed.get(missingReceipt.id)?.state).toBe('sent');
      const afterTimeout = (await (
        await request(`${base}/messages`, { text: 'Can we continue?' })
      ).json()) as TypedMessage;
      expect(runtime.store.typed.get(afterTimeout.id)?.state).toBe('queued');
      time.advance(29_999);
      expect(runtime.store.typed.get(missingReceipt.id)?.state).toBe('sent');
      time.advance(1);
      expect(runtime.store.typed.get(missingReceipt.id)).toMatchObject({
        state: 'interrupted',
        error: 'Live text delivery is unconfirmed',
      });
      expect(runtime.live.immediateWork).toBe(false);
      peer.receive({
        type: 'session.thinking.appended',
        client_event_id: lateText['event_id'],
      });
      peer.receive({
        type: 'session.instructions.appended',
        client_event_id: lateInstruction['event_id'],
      });
      expect(runtime.store.typed.get(missingReceipt.id)?.state).toBe('interrupted');
      await state(afterTimeout.id, 'sent');
      peer.receive({ type: 'session.closed', reason: 'transport_closed' });
      expect(runtime.store.typed.get(afterTimeout.id)?.state).toBe('interrupted');
      expect(inputs).toHaveLength(1);
      expect(JSON.stringify(peer.requests)).not.toContain(btoa('backend-only-binary'));
      expect(inputs[0]!.attachments![0]!.data).toBe(btoa('backend-only-binary'));
      expect(runtime.messages.list()).toEqual([]);
      expect(
        runtime.store.conversations
          .history(session)
          .some(
            (entry) =>
              entry.origin === 'typed' &&
              entry.role === 'assistant' &&
              entry.text === 'I received your typed test and image.',
          ),
      ).toBe(true);
    } finally {
      cleanup.forEach((close) => close());
      runtime.close();
      rmSync(root, { force: true, recursive: true });
    }
  });
}

test('conversation text choice leaves direct call text on Live and routes attachments to the chosen Responses model', async () => {
  const { responsesPeer } = await import('./responses-peer');
  const root = mkdtempSync(join(tmpdir(), 'ovh-call-text-choice-'));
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
responsesModel="gpt-6-luna"
responsesEffort="high"
delegation="responses"
[profile.dispatcher]
adapter="openai"
model="gpt-6-luna"
api_key="env:OPENAI_API_KEY"
reasoning_effort="high"
`,
  );
  const voice = provider();
  const text = responsesPeer();
  text.release();
  const runtime = start(
    { cwd: root, home, port: 0 },
    {
      liveSockets: voice.factory,
      textModelHttp: (_url, init) => fetch(`${text.url}/responses`, init),
    },
  );
  const cleanup: (() => void)[] = [];
  const request = (path: string, method: string, body?: unknown) =>
    fetch(new URL(path, runtime.url), {
      method,
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  try {
    await client(runtime.url, cleanup);
    const session = runtime.store.events(0)[0]!.sessionId;
    const base = `/v1/conversations/${conversationId(session)}`;
    const before = voice.requests.length;
    expect((await request(`${base}/text-model`, 'PUT', { model: 'gpt-6.1-terra' })).status).toBe(
      200,
    );
    expect(voice.requests).toHaveLength(before);
    const direct = (await (
      await request(`${base}/messages`, 'POST', { text: 'Speak this typed question' })
    ).json()) as TypedMessage;
    expect(runtime.store.typed.get(direct.id)?.state).toBe('sent');
    expect(text.requests).toHaveLength(0);
    const directFrames = voice.requests.slice(before);
    for (const [sent, received] of [
      ['session.thinking.append', 'session.thinking.appended'],
      ['session.instructions.append', 'session.instructions.appended'],
    ]) {
      const frame = directFrames.find((event) => event['type'] === sent)!;
      expect(frame).toBeDefined();
      voice.receive({ type: received, client_event_id: frame['event_id'], end_ms: 650 });
    }
    expect(runtime.store.typed.get(direct.id)?.state).toBe('delivered');
    const image = (await (
      await request(`${base}/attachments`, 'POST', {
        name: 'image.png',
        mediaType: 'image/png',
        data: 'YWJj',
      })
    ).json()) as ConversationAttachment;
    const attached = (await (
      await request(`${base}/messages`, 'POST', {
        text: 'Read this image',
        attachments: [image.id],
      })
    ).json()) as TypedMessage;
    if (runtime.store.typed.get(attached.id)?.state !== 'completed')
      await new Promise<void>((resolve) => {
        const stop = runtime.store.subscribe((event) => {
          if (
            event.type === 'conversation.message' &&
            runtime.store.typed.get(attached.id)?.state === 'completed'
          ) {
            stop();
            resolve();
          }
        });
      });
    expect(text.requests).toHaveLength(1);
    expect(text.requests[0]!.body['model']).toBe('gpt-6.1-terra');
    expect(text.requests[0]!.body['reasoning']).toEqual({ effort: 'high' });
    expect(JSON.stringify(text.requests[0]!.body['input'])).toContain('data:image/png;base64,YWJj');
    expect(runtime.store.voice.calls.total(session).active).toBe(true);
    expect(voice.requests.filter((event) => event['type'] === 'session.start')).toHaveLength(1);
  } finally {
    for (const close of cleanup) close();
    runtime.close();
    text.close();
    rmSync(root, { force: true, recursive: true });
  }
});
