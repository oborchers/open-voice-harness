import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { start } from '@ovh/server';
import { conversationId } from '@ovh/core';
import type { ConversationAttachment, ModelTurn, TypedMessage } from '@ovh/core/contracts';
import { fitsAppend } from '../../packages/live/src/gpt-injection';
import { client, provider } from './live-tool-helper';

for (const mode of ['responses', 'client']) {
  test(`GPT-Live ${mode} receives external typed context and a spoken backchannel answer, images stay in the text backend`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'ovh-typed-live-'));
    const home = join(root, 'home');
    mkdirSync(home);
    writeFileSync(
      join(home, 'config.toml'),
      `config_version=1
[profile]
prompt="Fixture"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model = "gpt-live-1.1"
voice = "nuri"
responsesModel = "test-backend"
transport = "websocket"
delegation = "${mode}"
[profile.dispatcher]
adapter="openai-compatible"
model="fixture"
base_url="http://127.0.0.1:1"
`,
    );
    const peer = provider();
    const inputs: ModelTurn[] = [];
    const runtime = start(
      { cwd: root, home, port: 0 },
      {
        liveSockets: peer.factory,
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
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': path },
          body: JSON.stringify(value),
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
      if (runtime.store.typed.get(accepted.id)!.state !== 'completed')
        await new Promise<void>((resolve) => {
          const off = runtime.store.subscribe((event) => {
            if (
              event.type === 'conversation.message' &&
              runtime.store.typed.get(accepted.id)!.state === 'completed'
            ) {
              off();
              resolve();
            }
          });
        });
      const thinking = peer.requests.filter((value) => value['type'] === 'session.thinking.append');
      const commentary = peer.requests.filter(
        (value) => value['type'] === 'session.commentary.append',
      );
      expect(thinking.length).toBeGreaterThan(1);
      const restored = thinking
        .map(
          ({ content }) =>
            (JSON.parse(String(content)) as { external: { text: string } }).external.text,
        )
        .join('');
      expect(JSON.parse(restored)).toEqual({
        callerTyped: {
          text: 'Can you see my test? ' + 'ä 🎤 "引用". '.repeat(350),
          attachments: [image.id],
        },
        responsePending: true,
      });
      expect(JSON.stringify(commentary)).toContain('I received your typed test and image.');
      expect(
        [...thinking, ...commentary].every((value) => fitsAppend(String(value['content']))),
      ).toBe(true);
      expect(JSON.stringify(peer.requests)).not.toContain(btoa('backend-only-binary'));
      expect(inputs[0]!.attachments![0]!.data).toBe(btoa('backend-only-binary'));
      expect(runtime.messages.list()[0]!.details.priority).toBe('now');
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
