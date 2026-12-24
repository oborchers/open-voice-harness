import { afterEach, expect, test } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import { createToken } from '@ovh/server';
import type {
  ConversationView,
  DatabasePort,
  FileDownloadTicket,
  FileUploadTicket,
  JsonValue,
  TranscriptToolEvent,
} from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { post } from './mcp-helper';
import { client, provider } from './live-tool-helper';
import { cleanup, outcome, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

const marker = 'zephyrquince';
const noFields = {
  id: null,
  title: null,
  text: null,
  edits: null,
  revision: null,
  result_id: null,
  offset: null,
};
const png = () => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), randomBytes(600)]);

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
  const auth = { Authorization: `Bearer ${createToken(options, 'content-agent')}` };
  const peer = provider();
  const runtime = start(options, { liveSockets: peer.factory });
  cleanup.push(() => runtime.close());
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
  const rest = (path: string, method: string, headers: Record<string, string>, body?: JsonValue) =>
    fetch(new URL(path, runtime.url), {
      method,
      headers: { ...headers, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  /** One tool call of the voice model. */
  const model = async (id: string, input: JsonValue) => {
    const output = peer.result(id);
    peer.call(id, 'artifact', input);
    const { external } = JSON.parse((await output).item.output) as { external: { text: string } };
    return outcome(external);
  };
  const conversation = () => runtime.store.session(runtime.messages.ports.sessionId).conversationId;
  const entries = async () => {
    const response = await rest(`v1/conversations/${conversation()}`, 'GET', {});
    return ((await response.json()) as ConversationView).entries.filter(
      (entry) => !entry.toolDelivery,
    );
  };
  const create = async (title: string, text: string, key: string) => {
    const made = await tool('artifact_create', {
      conversation_id: conversation(),
      title,
      text,
      idempotency_key: key,
    });
    return made['artifact_id'] as string;
  };
  const injected = () =>
    peer.requests
      .filter(({ type }) => type === 'session.thinking.append')
      .map(({ content }) => content as string)
      .filter((content) => content.includes('deleted'));
  return { runtime, peer, auth, tool, rest, model, conversation, entries, create, injected };
}

/** Every stored row that still holds the words, by table. */
function holding(runtime: Awaited<ReturnType<typeof setup>>['runtime'], words: string): string[] {
  const { db } = runtime.store as unknown as { db: DatabasePort };
  const tables = db.query("SELECT name FROM sqlite_master WHERE type='table'").all() as {
    name: string;
  }[];
  return tables
    .map(({ name }) => name)
    .filter((name) => JSON.stringify(db.query(`SELECT * FROM "${name}"`).all()).includes(words));
}

test('a deleted text leaves one line and no wording anywhere; its image and the other text stay', async () => {
  const app = await setup();
  const bytes = png();
  const upload = (await app.tool('file_upload', {
    conversation_id: app.conversation(),
    name: 'photo.png',
    media_type: 'image/png',
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  })) as unknown as Required<FileUploadTicket>;
  await fetch(upload.upload_url, { method: 'POST', body: bytes as BodyInit });
  const wording = `First ${marker}\n\n![A chart](${upload.file_id})`;
  const doomed = await app.create(`Draft ${marker}`, wording, 'doomed');
  const kept = await app.create('Kept', 'Stays.', 'kept');
  await app.tool('artifact_edit', {
    artifact_id: doomed,
    revision: 1,
    edits: [{ old: 'First', new: 'Second' }],
    idempotency_key: 'change',
  });
  await app.model('open', { action: 'open', ...noFields, id: doomed });
  expect(holding(app.runtime, marker).length).toBeGreaterThan(0);

  expect(await app.tool('artifact_delete', { artifact_id: doomed })).toMatchObject({
    artifact_id: doomed,
    state: 'deleted',
    isError: false,
  });

  expect(holding(app.runtime, marker)).toEqual([]);
  const listed = await app.rest(`v1/conversations/${app.conversation()}/artifacts`, 'GET', {});
  expect(((await listed.json()) as { artifacts: { id: string }[] }).artifacts).toMatchObject([
    { id: kept },
  ]);
  const lines = (await app.entries()).filter(
    ({ toolEvent }) => toolEvent?.artifactDeleted || toolEvent?.tool.startsWith('artifact'),
  );
  expect(lines.map(({ toolEvent }) => toolEvent!.artifactId ?? toolEvent)).toEqual([
    { kind: 'tool_result', tool: 'artifact', state: 'completed', artifactDeleted: true },
    kept as TranscriptToolEvent['artifactId'] & string,
  ]);
  const download = (await app.tool('file_download', {
    conversation_id: app.conversation(),
    file_id: upload.file_id,
  })) as unknown as Required<FileDownloadTicket>;
  const fetched = await fetch(download.download_url);
  expect(Buffer.from(await fetched.arrayBuffer())).toEqual(bytes);

  // A retry of the create is recognised and brings nothing back.
  const again = { conversation_id: app.conversation(), title: `Draft ${marker}`, text: wording };
  const retry = await app.rest(
    'v1/artifacts',
    'POST',
    { ...app.auth, 'Idempotency-Key': 'doomed' },
    again,
  );
  expect([retry.status, await retry.json()]).toEqual([
    409,
    { error: 'Idempotency key belongs to deleted content' },
  ]);
  expect(await app.tool('artifact_delete', { artifact_id: doomed })).toMatchObject({
    code: 'not_found',
    isError: true,
  });
}, 20000);

test('the user and the model delete; the running call hears only of the user', async () => {
  const app = await setup();
  const mine = await app.create('One', 'First wording', 'one');
  const theirs = await app.create('Two', 'Second wording', 'two');
  const removed = await app.rest(`v1/artifacts/${mine}`, 'DELETE', {});
  expect([removed.status, await removed.json()]).toEqual([200, { deletedId: mine }]);
  await Bun.sleep(100);
  expect(app.injected()).toHaveLength(1);
  expect(app.injected()[0]).toContain(mine);

  const result = await app.model('delete', { action: 'delete', ...noFields, id: theirs });
  expect(result).toMatchObject({
    status: 'succeeded',
    result: { artifactId: theirs, state: 'deleted' },
  });
  await Bun.sleep(100);
  expect(app.injected()).toHaveLength(1);
  expect(app.runtime.store.artifacts.all(app.runtime.messages.ports.sessionId)).toEqual([]);
  // One line for each text, none for the call that deleted.
  const tools = (await app.entries()).filter(({ toolEvent }) => toolEvent);
  expect(tools.map(({ toolEvent }) => toolEvent!.artifactDeleted)).toEqual([true, true]);
  // A model hears the same fact, without the wording.
  const history = app.runtime.store.modelHistory.voiceHistory(app.runtime.messages.ports.sessionId);
  expect(history.map(({ text }) => text)).toContain('A text of this conversation was deleted.');
  expect(JSON.stringify(history)).not.toContain('wording');
}, 20000);
