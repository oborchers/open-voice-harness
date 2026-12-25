import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createToken } from '@ovh/server';
import { conversationId } from '@ovh/core';
import type { ConversationAttachment, TypedMessage } from '@ovh/core/contracts';
import { startTestRuntime } from '../fixtures/runtime';
import { client, geminiPeer } from './live-tool-helper';

test('Gemini image and text answer always requests a short spoken response as own model context', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-typed-gemini-'));
  const home = join(root, 'home');
  mkdirSync(home);
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
prompt="Fixture"
[profile.live]
adapter="gemini-live"
[profile.live.adapters.gemini-live]
model="gemini-live-1"
`,
  );
  const peer = geminiPeer();
  const runtime = startTestRuntime(
    { cwd: root, home, port: 0 },
    {
      liveSockets: peer.factory,
      textModel: {
        turn: () =>
          Promise.resolve({
            text: 'The picture shows a red house.',
            toolCalls: [],
            finish: 'stop',
          }),
      },
    },
  );
  const cleanup: (() => void)[] = [];
  const session = runtime.store.events(0)[0]!.sessionId;
  const base = `/v1/conversations/${conversationId(session)}`;
  const post = (path: string, value: unknown) =>
    fetch(new URL(path, runtime.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify(value),
    });
  try {
    await client(runtime.url, cleanup);
    const image = (await (
      await post(`${base}/attachments`, {
        name: 'picture.png',
        mediaType: 'image/png',
        data: 'YWJj',
      })
    ).json()) as ConversationAttachment;
    const sent = Promise.withResolvers<void>();
    const off = runtime.store.subscribe((event) => {
      if (event.type === 'live.injectSent' && JSON.stringify(event.data).includes('_answer'))
        sent.resolve();
    });
    cleanup.push(off);
    const response = await post(`${base}/messages`, {
      text: 'What does this picture show?',
      attachments: [image.id],
    });
    expect(response.status).toBe(200);
    const message = (await response.json()) as TypedMessage;
    await sent.promise;
    const own = () =>
      peer
        .inputs()
        .find(({ texts }) =>
          texts.some(
            (text) =>
              text.includes('"assistantReply"') && text.includes('The picture shows a red house.'),
          ),
        );
    // The server reports the send before the page has passed it on.
    for (let tries = 0; !own() && tries < 400; tries++) await Bun.sleep(5);
    const contribution = own();
    expect(contribution).toBeDefined();
    expect(contribution!.mode).toBe('queue');
    expect(contribution!.texts[0]).toContain('What does this picture show?');
    const instruction = contribution!.texts.at(-1)!;
    expect(instruction).toContain('in your own words');
    expect(instruction).toContain('Do not read it verbatim or announce it as a message.');
    expect(instruction).toContain('without a sender');
    expect(JSON.stringify(contribution)).not.toContain('YWJj');
    expect(JSON.stringify(contribution)).not.toContain('notify');
    expect(runtime.store.typed.get(message.id)?.state).toBe('completed');
    expect(
      runtime.store.conversations
        .history(session)
        .filter((entry) => entry.role === 'assistant' && entry.typedMessageId === message.id),
    ).toHaveLength(1);
    expect(runtime.messages.list()).toEqual([]);
    {
      peer.answer('The picture shows a red house.');
      const spoken = () =>
        runtime.store.conversations.history(session).filter((entry) => entry.role === 'assistant');
      for (let tries = 0; spoken().length < 2 && tries < 400; tries++) await Bun.sleep(5);
      expect(
        runtime.store.conversations.history(session).filter((entry) => entry.role === 'assistant'),
      ).toHaveLength(2);
      expect(
        runtime.store.conversations
          .history(session)
          .filter((entry) => entry.role === 'assistant')
          .map((entry) => entry.origin),
      ).toEqual(['typed', 'voice']);
    }
    const foreign = Promise.withResolvers<void>();
    const stop = runtime.store.subscribe((event) => {
      if (event.type === 'live.injectSent' && !JSON.stringify(event.data).includes('_answer'))
        foreign.resolve();
    });
    cleanup.push(stop);
    const token = createToken({ cwd: root, home }, 'other-agent');
    const notice = await fetch(new URL('/v1/messages/notify', runtime.url), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        text: 'A real external update.',
        sender: 'other-agent',
        priority: 'now',
        idempotency_key: 'external-after-own-answer',
      }),
    });
    expect(notice.status).toBe(200);
    await runtime.tools.invoke('message_resume', {});
    await foreign.promise;
    for (
      let tries = 0;
      !JSON.stringify(peer.frames).includes('other-agent') && tries < 400;
      tries++
    )
      await Bun.sleep(5);
    expect(JSON.stringify(peer.frames)).toContain('other-agent');
    expect(runtime.config.values.profile.strings['backchannel_instructions']).toContain(
      'Name the sender and summarize a notice.',
    );
  } finally {
    cleanup.forEach((close) => close());
    runtime.close();
    rmSync(root, { force: true, recursive: true });
  }
});
