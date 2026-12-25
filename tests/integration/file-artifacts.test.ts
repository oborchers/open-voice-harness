import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createToken } from '@ovh/server';
import { conversationId } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type {
  Artifact,
  ConversationArtifacts,
  ConversationAttachment,
  ConversationView,
  FileUploadTicket,
  InboxPage,
  JsonValue,
  ModelTurn,
  TypedMessage,
} from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { textPdf } from '../fixtures/documents';
import { cleanup, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

type Reply = Record<string, JsonValue>;
// A line that fits its page: text beyond the edge is not read.
const lines = Array.from({ length: 20 }, () => 'The north path needs gravel.');
const report = textPdf(...lines, 'The last page names the budget of 42.');
const page = new TextEncoder().encode('<h1>Forecast</h1><p>Rain on Friday.</p>');

function app() {
  const options = workspace();
  const token = createToken(options, 'content-agent');
  const turns: ModelTurn[] = [];
  const runtime = start(options, {
    textModel: {
      turn(input: ModelTurn) {
        turns.push(structuredClone(input));
        return Promise.resolve({ text: 'Read.', toolCalls: [], finish: 'stop' as const });
      },
    },
  });
  cleanup.push(() => runtime.close());
  const session = () => runtime.messages.ports.sessionId;
  const conversation = () => conversationId(session());
  const send = (path: string, method: string, body?: unknown) =>
    fetch(new URL(path, runtime.url), {
      method,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        // A sender's call carries its key in the arguments.
        ...(path === 'mcp'
          ? { Authorization: `Bearer ${token}` }
          : { 'Idempotency-Key': crypto.randomUUID() }),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const tool = async (name: string, args: JsonValue): Promise<Reply> => {
    const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } };
    const body = (await (await send('mcp', 'POST', call)).json()) as {
      result?: { structuredContent: Reply };
      error?: { message: string };
    };
    const rpc = body.error && { rpc: body.error.message };
    return { ...body.result?.structuredContent, ...rpc };
  };
  const stored = (id: string) => join(options.home, 'state/attachments', session(), id);
  /** A file as another session puts it into the conversation. */
  const upload = async (name: string, type: string, bytes: Uint8Array, key = name) => {
    const made = (await tool('file_upload', {
      conversation_id: conversation(),
      name,
      media_type: type,
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      idempotency_key: key,
    })) as unknown as FileUploadTicket & { rpc?: string };
    if (made.upload_url) await fetch(made.upload_url, { method: 'POST', body: Buffer.from(bytes) });
    return made;
  };
  const view = async () =>
    (await (await send(`v1/conversations/${conversation()}`, 'GET')).json()) as ConversationView;
  const list = async () =>
    (
      (await (
        await send(`v1/conversations/${conversation()}/artifacts`, 'GET')
      ).json()) as ConversationArtifacts
    ).artifacts;
  const inbox = async (kind: 'artifact' | 'notice') =>
    ((await (await send(`v1/inbox?kind=${kind}`, 'GET')).json()) as InboxPage).items;
  /** A file as the user attaches it to a typed message. */
  const attach = async (name: string, mediaType: string, bytes: Uint8Array) => {
    const data = Buffer.from(bytes).toString('base64');
    const path = `v1/conversations/${conversation()}/attachments`;
    const response = await send(path, 'POST', { name, mediaType, data });
    return (await response.json()) as ConversationAttachment;
  };
  const ask = async (text: string, attachments: string[]) => {
    const path = `v1/conversations/${conversation()}/messages`;
    const { id } = (await (await send(path, 'POST', { text, attachments })).json()) as TypedMessage;
    await until(() => !['queued', 'running'].includes(runtime.store.typed.get(id)!.state));
    return turns.at(-1)!;
  };
  return {
    ...{ runtime, send, tool, upload, attach, ask, view, list, inbox },
    ...{ stored, session, conversation },
  };
}

async function until(ready: () => boolean) {
  const started = Date.now();
  while (!ready()) {
    if (Date.now() - started > 4000) throw new Error('Timed out');
    await Bun.sleep(5);
  }
}

test('a file becomes one closed artifact with a summary, read page by page and never edited', async () => {
  const s = app();
  const { file_id: file } = await s.upload('report.pdf', 'application/pdf', report);
  // Uploading alone shows nothing.
  expect(await s.list()).toEqual([]);
  const input = { conversation_id: s.conversation(), title: 'Path report', file_id: file };
  const made = await s.tool('artifact_create', input);
  expect(made).toMatchObject({ revision: 1, state: 'closed' });
  expect(await s.tool('artifact_create', { ...input, title: 'Again' })).toEqual(made);
  const [listed] = await s.list();
  expect(listed).toMatchObject({
    title: 'Path report',
    unread: true,
    file: { id: file, name: 'report.pdf', mediaType: 'application/pdf', size: report.length },
  });
  expect(await s.inbox('artifact')).toMatchObject([{ kind: 'artifact', subject: 'Path report' }]);

  const id = made['artifact_id'] as string;
  const read = await s.tool('artifact_read', { artifact_id: id });
  expect(read).toMatchObject({ file_id: file, name: 'report.pdf', next_offset: null });
  expect((read['text'] as string).length).toBe(600);
  expect(read['text']).toStartWith('[Page 1]');
  expect(read['document']).toContain('[Page 21]\nThe last page names the budget of 42.');

  const change = { artifact_id: id, revision: 1, text: 'Rewritten' };
  expect(await s.tool('artifact_edit', change)).toMatchObject({ code: 'view_only' });
  const rest = await s.send(`v1/artifacts/${id}`, 'POST', { action: 'undo', revision: 1 });
  expect(rest.status).toBe(409);
});

test('a summary of the sender stays, and only a PDF or HTML file of the conversation is taken', async () => {
  const s = app();
  const { file_id: file } = await s.upload('page.html', 'text/html', page);
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(64)]);
  const { file_id: picture } = await s.upload('photo.png', 'image/png', png);
  const create = (more: Record<string, JsonValue>) =>
    s.tool('artifact_create', { conversation_id: s.conversation(), title: 'Weather', ...more });
  for (const id of [picture, 'upl_01K00000000000000000000000'])
    expect(await create({ file_id: id })).toHaveProperty(
      'rpc',
      expect.stringContaining('has no PDF or HTML file'),
    );
  expect(await create({})).toHaveProperty('rpc', expect.stringContaining('text or file_id'));
  const made = await create({ file_id: file, text: 'Friday stays wet.' });
  const found = (await (
    await s.send(`v1/artifacts/${made['artifact_id'] as string}`, 'GET')
  ).json()) as Artifact;
  expect(found.data).toMatchObject({ text: 'Friday stays wet.', file: { id: file } });
});

test('a notice with a file has one inbox entry and lists the file once', async () => {
  const s = app();
  const { file_id: file } = await s.upload('report.pdf', 'application/pdf', report);
  const notice = { text: 'The report is ready.', priority: 'pause', sender: 'writer' };
  await s.tool('notify', { ...notice, files: [file] });
  await s.tool('notify', { ...notice, text: 'Once more.', files: [file] });
  await until(() => s.runtime.store.artifacts.all(s.session()).length > 0);
  expect(await s.list()).toMatchObject([
    { title: 'report.pdf', unread: false, changedBy: { kind: 'client', name: 'writer' } },
  ]);
  expect(await s.inbox('notice')).toHaveLength(2);
  expect(await s.inbox('artifact')).toEqual([]);
});

test('deleting a file removes its bytes, its text and every mention, for good', async () => {
  const s = app();
  const html = await s.attach('notes.html', 'text/html', page);
  const pdf = await s.attach('report.pdf', 'application/pdf', report);
  await s.ask('Read both', [html.id, pdf.id]);
  await until(() => s.runtime.store.artifacts.all(s.session()).length === 2);
  expect(await s.list()).toMatchObject([
    { changedBy: { kind: 'user' }, unread: false },
    { changedBy: { kind: 'user' }, unread: false },
  ]);
  expect(await s.inbox('artifact')).toEqual([]);
  const shared = await s.upload('shared.pdf', 'application/pdf', report);
  const notice = { text: 'Look.', priority: 'pause', sender: 'writer', files: [shared.file_id] };
  await s.tool('notify', notice);
  await until(() => s.runtime.store.artifacts.all(s.session()).length === 3);

  for (const { id } of await s.list())
    expect((await s.send(`v1/artifacts/${id}`, 'DELETE')).status).toBe(200);

  for (const id of [html.id, pdf.id, shared.file_id]) {
    for (const suffix of ['', '.json', '.txt'])
      expect(existsSync(s.stored(id) + suffix)).toBe(false);
    const path = `v1/conversations/${s.conversation()}/attachments/${id}`;
    expect((await s.send(path, 'GET')).status).toBe(404);
  }
  const after = await s.view();
  const kept = JSON.stringify([after, s.runtime.store.events(0, 1000, s.session())]);
  for (const name of ['notes.html', 'report.pdf', 'shared.pdf', 'Forecast', 'north path'])
    expect(kept).not.toContain(name);
  expect(after.entries.flatMap(({ attachments }) => attachments ?? [])).toMatchObject(
    Array(3).fill({ problem: 'File deleted' }),
  );
  expect(after.entries.filter(({ toolEvent }) => toolEvent?.fileDeleted)).toEqual([]);

  // Neither a repeated upload nor a later message brings a deleted file back.
  const again = await s.upload('shared.pdf', 'application/pdf', report);
  expect(again).toHaveProperty('rpc', expect.stringContaining('This file was deleted'));
  const turn = await s.ask('And now?', []);
  expect(turn.attachments ?? []).toEqual([]);
  expect(await s.list()).toEqual([]);
});

test('a result file of an agent gets the same sheet and the same deletion', async () => {
  const s = app();
  const { store } = s.runtime;
  const session = s.session();
  const task = parseId('task', 'task_01K00000000000000000000001');
  store.putRecord({
    id: task,
    sessionId: session,
    conversationId: s.conversation(),
    state: 'completed',
    data: {
      agent: 'worker',
      title: 'Report',
      output: 'Done.',
      finishedAt: '2026-12-10T12:00:00.000Z',
    },
  });
  const writer = store.acpOutput.writer(task, { after: () => () => undefined });
  const chunk = (content: JsonValue, phase: 'turn' | 'history' = 'turn') =>
    writer.write({
      phase,
      update: { sessionUpdate: 'agent_message_chunk', content },
    });
  const blob = Buffer.from(report).toString('base64');
  chunk({
    type: 'resource',
    resource: { uri: 'file:///out/result.pdf', mimeType: 'application/pdf', blob },
  });
  chunk({ type: 'text', text: 'Written.' });
  // A resumed agent session repeats the answer, the file with it.
  chunk(
    {
      type: 'resource',
      resource: { uri: 'file:///out/result.pdf', mimeType: 'application/pdf', blob },
    },
    'history',
  );
  chunk({ type: 'text', text: 'Earlier words.' }, 'history');
  writer.flush();
  store.transcript(session, {
    role: 'agent',
    origin: 'agent',
    hearing: 'received',
    text: 'Done.',
    taskId: task,
    toolEvent: { kind: 'agent_result', tool: 'agent_submit', source: 'worker', state: 'completed' },
  });
  await until(() => store.artifacts.all(session).length > 0);
  const [found] = store.artifacts.all(session);
  expect(found!.data).toMatchObject({
    title: 'result.pdf',
    changedBy: { kind: 'client', name: 'worker' },
    file: { mediaType: 'application/pdf' },
  });
  expect(found!.data.text).toStartWith('[Page 1]');
  const file = found!.data.file!.id;
  const length = store.acpOutput.page(task).total;

  store.deleteArtifact(found!, 'user');
  const path = `v1/conversations/${s.conversation()}/attachments/${file}`;
  expect((await s.send(path, 'GET')).status).toBe(404);
  const output = store.acpOutput.page(task);
  expect(output.total).toBe(length);
  expect(output.output).not.toContain(blob.slice(0, 40));
  expect(output.output).toContain('Written.');
  const rest = store.acpOutput.page(task, output.nextOffset!).output;
  expect(rest).not.toContain(blob.slice(0, 40));
  expect(rest).toContain('Earlier words.');
  const entry = (await s.view()).entries.find(({ taskId }) => taskId === task)!;
  expect(entry.attachments).toMatchObject([{ problem: 'File deleted' }]);
  await Bun.sleep(20);
  expect(store.artifacts.all(session)).toEqual([]);
});
