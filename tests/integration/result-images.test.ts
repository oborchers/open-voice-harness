import { afterEach, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { conversationId, taskText } from '@ovh/core';
import type { ConversationView, ModelStep } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { html, paddedPng, svg } from '../fixtures/images';
import { waitAgentTask } from './agent-wait';
import { cleanup, httpPeer, put, workspace } from './mcp-helpers';

afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close()),
);

const profile = (log: string) => `[auth]
mode="none"
[profile.approvals]
mode="auto"
[profile.dispatcher]
adapter="openai-compatible"
model="fixture"
base_url="http://127.0.0.1:1"
[profile.agents.worker]
backend="acp"
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify([resolve('tests/fixtures/acp-session-peer.mjs'), log, 'images'])}
`;

type Runtime = ReturnType<typeof start>;
const entries = async (app: Runtime, path: string) => {
  const response = await fetch(new URL(`${path}?includeAttachmentStatus=true`, app.url));
  const body = await response.text();
  return { body, entries: (JSON.parse(body) as ConversationView).entries };
};
const images = (view: Awaited<ReturnType<typeof entries>>) =>
  view.entries.flatMap(({ attachments }) => attachments ?? []);
const bytes = async (app: Runtime, reference: string) => {
  const response = await fetch(new URL(reference, app.url));
  return {
    status: response.status,
    type: response.headers.get('content-type'),
    data: Buffer.from(await response.arrayBuffer()).toString('base64'),
  };
};

function fixture(steps: ModelStep[], result: Parameters<typeof httpPeer>[0]) {
  const options = workspace();
  writeFileSync(
    join(options.home, 'config.toml'),
    `config_version=1\n${profile(join(options.root, 'acp.ndjson'))}`,
  );
  const peer = httpPeer({
    tools: [{ name: 'capture', inputSchema: { type: 'object', additionalProperties: false } }],
    ...result,
  });
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1\n[servers.shot]\ntransport="http"\nurl="${peer.url}"\n`,
  );
  const turns: string[] = [];
  const open = () => {
    const app = start(options, {
      textModel: {
        turn(input) {
          turns.push(JSON.stringify(input));
          return Promise.resolve(steps.shift() ?? { text: 'Done', toolCalls: [], finish: 'stop' });
        },
      },
    });
    cleanup.push(() => app.close());
    return app;
  };
  const app = open();
  const session = app.store.conversations.selected(options.cwd)!;
  return { app, open, turns, options, path: `/v1/conversations/${conversationId(session)}` };
}

const call = (name: string, input: unknown): ModelStep => ({
  text: '',
  finish: 'tools',
  toolCalls: [{ id: name, name, input: input as ModelStep['toolCalls'][number]['input'] }],
});
const captureSteps = () => [
  call('mcp_discover', { server: 'shot', cursor: null }),
  call('mcp_call', { name: 'shot__capture', arguments: '{}' }),
];

async function ask(app: Runtime, path: string) {
  const done = new Promise<void>((resolveDone) => {
    const stop = app.store.subscribe((event) => {
      const message = event.data as { state?: string };
      if (event.type === 'conversation.message' && message.state === 'completed') {
        stop();
        resolveDone();
      }
    });
  });
  const response = await fetch(new URL(`${path}/messages`, app.url), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify({ text: 'Take a screenshot' }),
  });
  expect(response.status).toBe(200);
  await done;
}

test('an MCP tool image shows at its result, survives a restart and leaves with the conversation', async () => {
  // Larger than the former 1 MiB protocol limit.
  const shot = paddedPng(2_000_000);
  const f = fixture(captureSteps(), {
    result: {
      content: [
        { type: 'text', text: 'Screenshot taken' },
        { type: 'image', data: shot, mimeType: 'image/jpeg' },
      ],
    },
  });
  await ask(f.app, f.path);
  const view = await entries(f.app, f.path);
  const [image] = images(view);
  expect(images(view)).toHaveLength(1);
  // The content decides the type, not the sender.
  expect(image).toMatchObject({ kind: 'image', mediaType: 'image/png', availability: 'available' });
  const result = view.entries.find(({ attachments }) => attachments?.length)!;
  expect(result.toolEvent).toMatchObject({ kind: 'tool_result', tool: 'capture' });
  expect(await bytes(f.app, image!.reference)).toEqual({
    status: 200,
    type: 'image/png',
    data: shot,
  });
  const marker = shot.slice(0, 80);
  expect(view.body).not.toContain(marker);
  expect(f.turns.at(-1)).not.toContain(marker);
  expect(f.turns.at(-1)).toContain(image!.reference);
  expect(JSON.stringify(f.app.store.events(0))).not.toContain(marker);
  f.app.close();
  const reopened = f.open();
  expect(images(await entries(reopened, f.path))).toEqual([image!]);
  expect((await bytes(reopened, image!.reference)).data).toBe(shot);
  const removed = await fetch(new URL(f.path, reopened.url), {
    method: 'DELETE',
    headers: { 'Idempotency-Key': 'remove' },
  });
  expect(removed.status).toBe(200);
  expect((await bytes(reopened, image!.reference)).status).toBe(404);
});

test('invalid and oversized MCP image data show a plain message instead of an image', async () => {
  const huge = paddedPng(20 * 1024 * 1024 + 1);
  const f = fixture(captureSteps(), {
    result: {
      content: [
        { type: 'image', data: svg, mimeType: 'image/svg+xml' },
        { type: 'image', data: html, mimeType: 'image/png' },
        { type: 'image', data: huge, mimeType: 'image/png' },
      ],
    },
  });
  await ask(f.app, f.path);
  const view = await entries(f.app, f.path);
  expect(images(view).map(({ kind, problem }) => [kind, problem])).toEqual([
    ['file', 'Image not shown: the data is not a PNG, JPEG, GIF or WebP image.'],
    ['file', 'Image not shown: the data is not a PNG, JPEG, GIF or WebP image.'],
    ['file', 'Image not shown: it is larger than the 20 MB upload limit.'],
  ]);
  expect(f.turns.at(-1)).not.toContain(svg);
  expect(f.turns.at(-1)).not.toContain(huge.slice(0, 80));
});

test('image data that is not base64 fails the call with a readable reason', async () => {
  const f = fixture(captureSteps(), {
    result: { content: [{ type: 'image', data: 'not base64!', mimeType: 'image/png' }] },
  });
  await ask(f.app, f.path);
  const view = await entries(f.app, f.path);
  expect(images(view)).toEqual([]);
  expect(view.body).toContain('such as broken image data');
  expect(view.body).not.toContain('not base64!');
});

test('agent images from tool content and raw output show at the agent result', async () => {
  const f = fixture([], {});
  const task = f.app.agents.submit('worker', taskText('screenshots'), 'images');
  await waitAgentTask(f.app.store, task.taskId, 'completed');
  const view = await entries(f.app, f.path);
  const result = view.entries.find(({ toolEvent }) => toolEvent?.kind === 'agent_result')!;
  const shown = (result.attachments ?? []).filter(({ kind }) => kind === 'image');
  expect(shown).toHaveLength(4);
  expect(result.attachments!.filter(({ problem }) => problem)).toHaveLength(1);
  for (const { reference } of shown)
    expect(await bytes(f.app, reference)).toMatchObject({ status: 200, type: 'image/png' });
  const marker = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    Buffer.alloc(12, 2),
  ]).toString('base64');
  const journal = () => {
    let text = '';
    for (let offset: number | null = 0; offset !== null;) {
      const page = f.app.store.acpOutput.page(task.taskId, offset);
      text += page.output;
      offset = page.nextOffset;
    }
    return text;
  };
  // A later update repeats the generated image bare.
  const repeated = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(64, 3)]);
  expect(journal()).not.toContain(repeated.toString('base64'));
  expect(journal()).toContain(shown[0]!.reference);
  expect(journal()).not.toContain(marker.slice(0, 16));
  expect(JSON.stringify(f.app.store.events(0))).not.toContain(marker.slice(0, 16));
  expect(view.body).not.toContain(marker.slice(0, 16));
});
