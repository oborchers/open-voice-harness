import { afterEach, expect, test } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { createToken } from '@ovh/server';
import type { FileDownloadTicket, FileUploadTicket, JsonValue } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { post } from './mcp-helper';
import { client, provider } from './live-tool-helper';
import { cleanup, outcome, put, workspace } from './mcp-helpers';
import { taskServer } from './mcp-task-peer';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const attachmentsKey = 'io.github.oborchers.open-voice-harness/attachments';
const conversationKey = 'io.github.oborchers.open-voice-harness/conversationId';
const png = () => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), randomBytes(600)]);
const missing = `upl_${'0'.repeat(26)}`;
const noFields = {
  id: null,
  title: null,
  text: null,
  edits: null,
  revision: null,
  result_id: null,
  offset: null,
};

async function setup() {
  const options = workspace(`[profile.approvals]
mode="auto"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="test"
voice="nuri"
responsesModel="test"
transport="websocket"
[profile.dispatcher]
adapter="openai"
model="test"
api_key="env:OPENAI_API_KEY"
`);
  const server = taskServer({ immediate: true });
  put(
    join(options.home, 'mcp.toml'),
    `config_version=1
[servers.sessions]
transport="http"
diagnostic_context=true
idempotency_keys={ask_session="request_id"}
url="${server.url}mcp"
`,
  );
  const auth = { Authorization: `Bearer ${createToken(options, 'content-agent')}` };
  const peer = provider();
  const runtime = start(options, { liveSockets: peer.factory });
  cleanup.push(() => runtime.close());
  await runtime.mcp.discover('sessions');
  await client(runtime.url, cleanup);
  const tool = async (name: string, args: JsonValue) => {
    const response = await post(runtime.url, 'tools/call', { name, arguments: args }, false, auth);
    const body = (await response.json()) as {
      result?: { structuredContent: Record<string, JsonValue>; isError: boolean };
      error?: { message: string };
    };
    return {
      ...body.result?.structuredContent,
      isError: body.result?.isError ?? true,
      ...(body.error ? { rpc: body.error.message } : {}),
    } as Record<string, JsonValue>;
  };
  const rest = (path: string, method: string, body: JsonValue) =>
    fetch(new URL(path, runtime.url), {
      method,
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  /** One tool call of the voice model. */
  const model = async (id: string, name: string, input: JsonValue) => {
    const output = peer.result(id);
    peer.call(id, name, input);
    const { external } = JSON.parse((await output).item.output) as { external: { text: string } };
    return outcome(external);
  };
  const conversation = () => runtime.store.session(runtime.messages.ports.sessionId).conversationId;
  /** A second conversation of the folder, without moving the call to it. */
  const other = () => runtime.store.create(options.cwd).conversationId;
  const upload = async (conversationId: string, bytes: Buffer, type = 'image/png') => {
    const made = (await tool('file_upload', {
      conversation_id: conversationId,
      name: type === 'image/png' ? 'photo.png' : 'report.pdf',
      media_type: type,
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    })) as unknown as Required<FileUploadTicket>;
    expect((await fetch(made.upload_url, { method: 'POST', body: bytes as BodyInit })).status).toBe(
      200,
    );
    return made.file_id;
  };
  const texts = () =>
    runtime.store.artifacts
      .writtenSince(runtime.messages.ports.sessionId, '')
      .map(({ data }) => data.text);
  return { runtime, server, tool, rest, model, conversation, other, upload, texts };
}

test('a text shows only images of its own conversation, whoever writes it', async () => {
  const app = await setup();
  const home = app.conversation();
  const image = await app.upload(home, png());
  const document = await app.upload(home, Buffer.from('%PDF-1.7 report'), 'application/pdf');
  const foreign = await app.upload(app.other(), png());
  const post = (file: string) => `Post\n\n![A chart](${file})\n\nThanks`;
  // An image line in code is text, and another address is left for the display to refuse.
  const good = `${post(image)}\n\n![Far](https://example.com/a.png)\n\n\`![x](upl_typed)\``;

  const made = await app.tool('artifact_create', {
    conversation_id: home,
    title: 'Post',
    text: good,
  });
  expect(made).toMatchObject({ revision: 1, isError: false });
  const id = made['artifact_id'] as string;

  const bad = [
    [missing, `This conversation has no file ${missing}. Nothing was changed.`],
    [foreign, `This conversation has no file ${foreign}. Nothing was changed.`],
    ['upl_typo', 'This conversation has no file upl_typo. Nothing was changed.'],
    [document, `${document} is not an image. Nothing was changed.`],
  ] as const;
  let turn = 0;
  for (const [file, reason] of bad) {
    const create = { conversation_id: home, title: 'Bad', text: post(file) };
    const change = { revision: 1, edits: [{ old: image, new: file }] };
    const refused = [
      await app.tool('artifact_create', create),
      await app.tool('artifact_edit', { artifact_id: id, ...change }),
      await app.tool('artifact_edit', {
        artifact_id: id,
        revision: 1,
        text: `> ![a][b]\n>\n> [b]: ${file}`,
      }),
    ];
    for (const result of refused) {
      expect(result['isError']).toBe(true);
      expect(JSON.stringify(result)).toContain(reason);
    }
    for (const response of [
      await app.rest('v1/artifacts', 'POST', create),
      await app.rest(`v1/artifacts/${id}`, 'PATCH', change),
    ]) {
      expect(response.status).toBe(400);
      expect(await response.text()).toContain(reason);
    }
    for (const input of [
      { action: 'open', ...noFields, title: 'Bad', text: post(file) },
      { action: 'edit', ...noFields, id, ...change },
    ]) {
      const result = await app.model(`bad-${turn++}`, 'artifact', input);
      expect(result.status).toBe('failed');
      expect(JSON.stringify(result.result)).toContain(reason);
    }
  }
  expect(app.texts()).toEqual([good]);
}, 20000);

test('the model keeps and swaps an image, and a receiver fetches it byte for byte', async () => {
  const app = await setup();
  const home = app.conversation();
  const [first, second] = [png(), png()];
  const old = await app.upload(home, first);
  const next = await app.upload(home, second);
  const made = await app.tool('artifact_create', {
    conversation_id: home,
    title: 'Post',
    text: `We launch on Friday.\n\n![A chart](${old})`,
  });
  const id = made['artifact_id'] as string;
  const change = (turn: string, revision: number, before: string, after: string) =>
    app.model(turn, 'artifact', {
      action: 'edit',
      ...noFields,
      id,
      revision,
      edits: [{ old: before, new: after }],
    });
  expect((await change('word', 1, 'Friday', 'Monday')).status).toBe('succeeded');
  expect(app.texts()[0]).toBe(`We launch on Monday.\n\n![A chart](${old})`);
  expect((await change('swap', 2, old, next)).status).toBe('succeeded');
  const text = `We launch on Monday.\n\n![A chart](${next})`;
  expect(app.texts()[0]).toBe(text);

  await app.model('send', 'mcp_call', {
    name: 'sessions__ask_session',
    arguments: JSON.stringify({ name: 'research', text: `{{${id}@3}}` }),
  });
  // The receiver gets the exact text, and beside it what it needs to fetch the file.
  expect((app.server.calls[0] as { text: string }).text).toBe(text);
  const { meta } = app.server.metas.find(({ method }) => method === 'tools/call')!;
  expect(meta[conversationKey]).toBe(home);
  const listed = meta[attachmentsKey] as { id: string }[];
  expect(listed.map(({ id: file }) => file)).toEqual([next]);
  const ticket = (await app.tool('file_download', {
    conversation_id: meta[conversationKey] as string,
    file_id: listed[0]!.id,
  })) as unknown as FileDownloadTicket;
  const fetched = await fetch(ticket.download_url);
  expect(Buffer.from(await fetched.arrayBuffer()).equals(second)).toBe(true);
}, 20000);
