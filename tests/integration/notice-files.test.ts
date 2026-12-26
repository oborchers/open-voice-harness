import { afterEach, expect, test } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import { createToken } from '@ovh/server';
import type {
  ConversationView,
  FileUploadTicket,
  InboxDetail,
  InboxPage,
  JsonValue,
  MessageView,
} from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { statusArgs } from '../fixtures/tool-args';
import { client, geminiPeer, provider } from './live-tool-helper';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const profile = (adapter: string) => `[profile.live]
adapter="${adapter}"
`;
const gpt = `${profile('gpt-live')}[profile.live.adapters.gpt-live]
model="test"
voice="nuri"
responsesModel="test"
[profile.dispatcher]
adapter="openai"
model="test"
api_key="env:OPENAI_API_KEY"
`;

const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), randomBytes(600)]);
const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(400)]);
const files = [
  { name: 'photo.png', media_type: 'image/png', bytes: png },
  { name: 'report.pdf', media_type: 'application/pdf', bytes: pdf },
];
type Reply = Record<string, JsonValue>;

function app(options = workspace(), ports: Parameters<typeof start>[1] = {}) {
  const token = createToken(options, 'content-agent');
  const runtime = start(options, ports);
  cleanup.push(() => runtime.close());
  const send = (path: string, body: JsonValue) =>
    fetch(new URL(path, runtime.url), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
  const tool = async (name: string, args: JsonValue) => {
    const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } };
    const body = (await (await send('mcp', call)).json()) as {
      result?: { structuredContent: Reply };
      error?: { message: string };
    };
    return { ...body.result?.structuredContent, ...(body.error && { rpc: body.error.message }) };
  };
  /** The user's own routes, which need no token here. */
  const user = (path: string, body?: JsonValue) =>
    fetch(new URL(path, runtime.url), {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const session = () => runtime.messages.ports.sessionId;
  const conversation = () => runtime.store.session(session()).conversationId;
  const view = async (id: string = conversation()) =>
    (await (await user(`v1/conversations/${id}`)).json()) as ConversationView;
  const upload = async (file: (typeof files)[number], to: string = conversation()) => {
    const made = (await tool('file_upload', {
      conversation_id: to,
      name: file.name,
      media_type: file.media_type,
      size: file.bytes.length,
      sha256: createHash('sha256').update(file.bytes).digest('hex'),
    })) as unknown as Required<FileUploadTicket>;
    const sent = await fetch(made.upload_url, { method: 'POST', body: file.bytes });
    expect(sent.status).toBe(200);
    return made.file_id;
  };
  const uploadBoth = async () => [await upload(files[0]!), await upload(files[1]!)];
  return { runtime, send, user, tool, conversation, view, upload, uploadBoth };
}

const notice = (ids: string[]) => ({
  text: 'The picture and the report are ready.',
  priority: 'pause',
  sender: 'content-agent',
  files: ids,
});
const metadata = (ids: string[]) =>
  files.map(({ name, media_type, bytes }, index) => ({
    file_id: ids[index]!,
    name,
    media_type,
    size: bytes.length,
  }));

/** Name, type, size and ID of each file reach the provider, their content never does. */
function expectMetadataOnly(payload: unknown, ids: string[]) {
  const sent = JSON.stringify(payload);
  for (const [index, file] of files.entries()) {
    for (const part of [ids[index]!, file.name, file.media_type, String(file.bytes.length)])
      expect(sent).toContain(part);
    expect(sent).not.toContain(file.bytes.toString('base64').slice(0, 40));
  }
}

async function until(ready: () => boolean) {
  const started = Date.now();
  while (!ready()) {
    if (Date.now() - started > 4000) throw new Error('Timed out');
    await Bun.sleep(5);
  }
}

test('a notice shows its files in the conversation and the inbox, once per key', async () => {
  const s = app();
  const ids = await s.uploadBoth();
  const input = { ...notice(ids), idempotency_key: 'files' };
  const made = (await s.tool('notify', input)) as unknown as MessageView;
  expect(made.details.files).toEqual(metadata(ids) as unknown as MessageView['details']['files']);
  const conversation = s.conversation();
  const reference = (id: string) => `/v1/conversations/${conversation}/attachments/${id}`;
  const attachments = files.map((file, index) => ({
    kind: index ? ('file' as const) : ('image' as const),
    reference: reference(ids[index]!),
    name: file.name,
    mediaType: file.media_type,
  }));
  expect((await s.view()).entries).toMatchObject([
    { role: 'agent', text: input.text, sender: 'content-agent', attachments },
  ]);

  const repeat = (await s.tool('notify', input)) as unknown as MessageView;
  expect(repeat.message.id).toBe(made.message.id);
  const changed = await s.tool('notify', { ...input, files: [ids[1]!] });
  expect(changed).toHaveProperty('rpc');
  expect((await s.view()).entries).toHaveLength(1);

  const page = (await (await s.user('v1/inbox?kind=notice')).json()) as InboxPage;
  expect(page.items).toHaveLength(1);
  const detail = (await (await s.user(`v1/inbox/${made.message.id}`)).json()) as InboxDetail;
  expect(detail.files).toEqual(attachments as InboxDetail['files']);

  for (const view of ['notices', 'notice_history']) {
    const read = await s.runtime.tools.invoke('conversation_updates', {
      view,
      offset: null,
      id: view === 'notices' ? made.message.id : null,
    });
    expectMetadataOnly(JSON.parse(read.text), ids);
  }
});

test('files reach a conversation the user has left, over MCP and REST', async () => {
  const s = app();
  const target = s.conversation();
  const ids = await s.uploadBoth();
  expect((await s.user('v1/conversations', {})).status).toBe(200);
  const input = { ...notice(ids), conversation_id: target, idempotency_key: 'away' };
  const made = (await s.tool('notify', input)) as unknown as MessageView;
  const repeat = (await (await s.send('v1/messages/notify', input)).json()) as MessageView;
  expect(repeat.message.id).toBe(made.message.id);
  const rest = await s.send('v1/messages/notify', { ...input, idempotency_key: 'rest' });
  expect(rest.status).toBe(200);
  const { entries } = await s.view(target);
  expect(entries.map(({ attachments }) => attachments?.length)).toEqual([2, 2]);

  // The selected conversation finds them without copying anything into itself.
  for (const id of [null, made.message.id]) {
    const read = await s.runtime.tools.invoke('status', statusArgs(id, { view: 'notices' }));
    expectMetadataOnly(JSON.parse(read.text), ids);
  }
});

test('a later call and its renewed connection restore the metadata of the files', async () => {
  const peer = provider();
  const s = app(workspace(gpt), { liveSockets: peer.factory });
  const ids = await s.uploadBoth();
  const made = (await s.tool('notify', notice(ids))) as unknown as MessageView;
  await s.runtime.tools.invoke('conversation_updates', {
    view: 'notices',
    offset: null,
    id: made.message.id,
  });
  await client(s.runtime.url, cleanup);
  expectMetadataOnly(peer.requests, ids);

  // A provider connection is renewed only while the caller has spoken lately.
  peer.receive({ type: 'session.input_transcript.delta', delta: 'Recent speech' });
  const before = peer.requests.length;
  peer.disconnect();
  const renewed = () => peer.requests.slice(before);
  await until(() => renewed().some(({ type }) => type === 'session.start'));
  await Bun.sleep(100);
  expectMetadataOnly(renewed(), ids);
});

test('an unknown file or a file of another conversation refuses the notice over MCP and REST', async () => {
  const s = app();
  const first = s.conversation();
  const own = await s.upload(files[0]!);
  const other = (await (await s.user('v1/conversations', {})).json()) as {
    conversation: { id: string };
  };
  const foreign = await s.upload(files[1]!, other.conversation.id);
  for (const id of ['upl_01K00000000000000000000000', foreign]) {
    const input = { ...notice([own, id]), conversation_id: first };
    expect(await s.tool('notify', input)).toHaveProperty(
      'rpc',
      expect.stringContaining(`File ${id} is not in the destination conversation`),
    );
    const rest = await s.send('v1/messages/notify', input);
    expect(rest.status).toBe(400);
    expect(((await rest.json()) as { error: string }).error).toContain('Nothing was sent');
  }
  expect((await s.view(first)).entries).toEqual([]);
  expect((await s.view(other.conversation.id)).entries).toEqual([]);
  const page = (await (await s.user('v1/inbox?kind=notice')).json()) as InboxPage;
  expect(page.items).toEqual([]);
});

test('a running GPT-Live call announces the files once from their metadata', async () => {
  const peer = provider();
  const s = app(workspace(gpt), { liveSockets: peer.factory });
  const ids = await s.uploadBoth();
  await client(s.runtime.url, cleanup);
  const spoken = () => peer.requests.filter(({ type }) => type === 'session.commentary.append');
  await s.tool('notify', notice(ids));
  await until(() => spoken().length > 0);
  await Bun.sleep(100);
  expect(spoken()).toHaveLength(1);
  expectMetadataOnly(spoken(), ids);
  expectMetadataOnly(peer.requests, ids);
  expect(JSON.stringify(peer.requests)).toContain('Say when it includes an image or a file.');
});

test('a running Gemini call announces the files once from their metadata', async () => {
  const peer = geminiPeer();
  const s = app(workspace(profile('gemini-live')), { liveSockets: peer.factory });
  const ids = await s.uploadBoth();
  await client(s.runtime.url, cleanup);
  const before = peer.frames.length;
  const spoken = () => peer.inputs(before).filter(({ mode }) => mode === 'queue');
  await s.tool('notify', notice(ids));
  await until(() => spoken().length > 0);
  await Bun.sleep(100);
  expect(spoken()).toHaveLength(1);
  expectMetadataOnly(spoken(), ids);
  // No file goes to the model natively: every input part is text.
  const parts = peer.frames.flatMap((frame) => frame.content ?? []);
  expect(parts.every((part) => (part as { type?: string }).type === 'text')).toBe(true);
});

test('the text model gets the metadata of the files and no native attachment', async () => {
  const bodies: string[] = [];
  const s = app(workspace(gpt), {
    liveSockets: provider().factory,
    textModelHttp: (_url, init) => {
      bodies.push(init?.body as string);
      return Promise.resolve(new Response('{}', { status: 400 }));
    },
  });
  const ids = await s.uploadBoth();
  await s.tool('notify', notice(ids));
  const asked = await s.user(`v1/conversations/${s.conversation()}/messages`, {
    text: 'What arrived?',
  });
  expect(asked.status).toBe(200);
  await until(() => bodies.length > 0);
  expectMetadataOnly(bodies[0], ids);
  expect(bodies[0]).not.toContain('input_image');
  expect(bodies[0]).not.toContain('input_file');
});
