import { expect, test } from 'bun:test';
import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseId } from '@ovh/core/contracts';
import type { ArtifactInput, SessionId } from '@ovh/core/contracts';
import { artifactTool } from '../../packages/agents/src/artifact';
import { toolInputs } from '../../packages/server/src/bootstrap/artifact-tool-input';
import { artifactPorts } from '../../packages/server/src/bootstrap/artifacts';
import { TypedContext } from '../../packages/server/src/ingress/typed-context';
import { artifactBrief, briefRefs } from '../../packages/server/src/ingress/voice-context';
import { AttachmentFiles } from '../../packages/server/src/platform/attachments';
import { harness } from './helpers';

const none = {};
const document = `[Page 1]\n${'gravel '.repeat(3000)}\n\n[Page 2]\nThe budget is 42.`;

function setup(text: string | undefined = document) {
  const { store, ids } = harness();
  const session = store.create('/work').id;
  const file = {
    id: parseId('upl', ids.next('upl')),
    name: 'report.pdf',
    mediaType: 'application/pdf',
    size: 5,
  };
  const artifact = store.artifacts.create(session, {
    id: parseId('art', ids.next('art')),
    title: 'Report',
    text: 'A short summary.',
    file,
    changedBy: { kind: 'client', name: 'writer' },
    closed: true,
  });
  const ports = artifactPorts(store, session, { text: () => text });
  const tool = (input: ArtifactInput, id: SessionId = session) =>
    artifactTool(id === session ? ports : artifactPorts(store, id), input) as Record<
      string,
      unknown
    >;
  const unread = () => store.inbox.unreadTexts(session, 5, 0).length;
  return { store, ids, session, artifact, file, tool, unread };
}

const open = (id: string, offset?: number) =>
  ({ action: 'open', ...none, id, offset }) as ArtifactInput;

test('the model reads the document page by page, and only the whole of it counts as read', () => {
  const s = setup();
  // Neither the summary in a state brief nor the first page is a read.
  expect(briefRefs(s.artifact)).toEqual([]);
  expect(artifactBrief(s.store, s.artifact, true)).toMatchObject({
    file: s.file,
    summary: 'A short summary.',
  });
  expect(artifactBrief(s.store, s.artifact, true)).not.toHaveProperty('text');
  const first = s.tool(open(s.artifact.id));
  expect(first).toMatchObject({ fileId: s.file.id, mediaType: 'application/pdf', state: 'open' });
  expect(first['text']).toStartWith('[Page 1]');
  expect(s.unread()).toBe(1);
  const rest = s.tool(open(s.artifact.id, first['nextOffset'] as number));
  expect(rest['text']).toContain('The budget is 42.');
  expect(rest['nextOffset']).toBeNull();
  expect(s.unread()).toBe(0);
  s.store.close();
});

test('a file without readable text says so and stays unread', () => {
  const s = setup('');
  expect(s.tool(open(s.artifact.id))).toMatchObject({
    text: '',
    note: expect.stringContaining('agent_submit') as string,
  });
  expect(s.unread()).toBe(1);
  s.store.close();
});

test('of a recording the model knows the name, type, size and words, and never reads it', () => {
  const s = setup();
  const { store, session, ids } = s;
  const recording = {
    id: parseId('upl', ids.next('upl')),
    name: 'memo.m4a',
    mediaType: 'audio/mp4',
    size: 5,
  };
  const made = store.artifacts.create(session, {
    id: parseId('art', ids.next('art')),
    title: 'Memo',
    text: 'Recorded in the garden.',
    file: recording,
    changedBy: { kind: 'client', name: 'writer' },
    closed: true,
  });
  const ports = artifactPorts(store, session, { text: () => undefined });
  const unread = s.unread();
  expect(artifactTool(ports, open(made.id))).toMatchObject({
    fileId: recording.id,
    mediaType: 'audio/mp4',
    name: 'memo.m4a',
    size: 5,
    senderWords: 'Recorded in the garden.',
    note: expect.stringContaining('claim nothing about its content') as string,
    text: '',
  });
  expect(s.unread()).toBe(unread);
  store.close();
});

test('a file cannot be edited, and no reference inserts it as a text', () => {
  const s = setup();
  const { id } = s.artifact;
  for (const input of [
    { action: 'edit', ...none, id, revision: 1, text: 'Rewritten' },
    { action: 'undo', ...none, id, revision: 1 },
  ] as const)
    expect(s.tool(input)).toMatchObject({ status: 'failed', code: 'view_only' });
  const resolve = toolInputs(s.store, s.session, { source: () => 'mcp:catalog' }, () => null);
  const call = {
    providerCallId: 'call',
    providerGen: 0,
    scope: 'live:1',
    name: 'agent_submit',
    input: { task: `{{${id}@1}}` },
  };
  expect(resolve([call] as never)[0]!.rejection).toContain(`Pass its file ID ${s.file.id}`);
  s.store.close();
});

test('a deleted file leaves messages, notices and their wording for a model behind', () => {
  const s = setup();
  const conversation = s.store.session(s.session).conversationId;
  const attachment = {
    kind: 'file' as const,
    reference: `/v1/conversations/${conversation}/attachments/${s.file.id}`,
    name: 'report.pdf',
  };
  const entry = { role: 'user', origin: 'typed', hearing: 'received' } as const;
  s.store.transcript(s.session, { ...entry, text: '', attachments: [attachment] });
  s.store.transcript(s.session, {
    ...entry,
    role: 'agent',
    text: 'Result',
    toolDelivery: true,
    attachments: [attachment],
  });
  const stored = (file_id: string) => ({ file_id, name: 'x', media_type: 'text/html', size: 1 });
  const notice = (files?: ReturnType<typeof stored>[]) => {
    const id = parseId('msg', s.ids.next('msg'));
    const data = {
      type: 'notify',
      sender: 'writer',
      principal: 'local',
      priority: 'pause',
      text: 'Look.',
      createdAt: '2026-12-10T12:00:00.000Z',
      ...(files && { files }),
    };
    s.store.putRecord({ id, sessionId: s.session, state: 'accepted', data });
    return id;
  };
  const other = 'upl_00000000000000000000000099';
  const both = notice([stored(s.file.id), stored(other)]);
  const only = notice([stored(s.file.id)]);
  const none = notice();

  s.store.deleteArtifact(s.artifact, 'user');

  const data = (id: string) => s.store.record(id)!.data as { files?: { file_id: string }[] };
  expect(data(both).files!.map(({ file_id }) => file_id)).toEqual([other]);
  expect(data(only)).not.toHaveProperty('files');
  expect(data(none)).not.toHaveProperty('files');
  const history = s.store.conversations.history(s.session);
  expect(history.flatMap(({ attachments }) => attachments ?? [])).toMatchObject([
    { problem: 'File deleted' },
    { problem: 'File deleted' },
  ]);
  expect(JSON.stringify(history)).not.toContain('report.pdf');
  s.store.close();
});

const stored = () =>
  new AttachmentFiles(join(tmpdir(), `ovh-files-${crypto.randomUUID()}`), {
    maxBytes: 100,
    mediaTypes: ['application/pdf'] as [string],
  });
const bytes = new TextEncoder().encode('%PDF-1.7');
const upload = { name: 'report.pdf', mediaType: 'application/pdf' };

test('no cache answers for a file that another instance deleted', () => {
  const root = join(tmpdir(), `ovh-files-${crypto.randomUUID()}`);
  const policy = { maxBytes: 100, mediaTypes: ['application/pdf'] as [string] };
  const reader = new AttachmentFiles(root, policy);
  const { session, file } = setup();
  reader.keep(session, file.id, upload, bytes);
  expect(reader.source(session, file.id).data).not.toBe('');
  new AttachmentFiles(root, policy).discard(session, file.id);
  expect(() => reader.source(session, file.id)).toThrow('Attachment not found');
  expect(() => reader.metadata(session, file.id)).toThrow('Attachment not found');
  expect(() => reader.keep(session, file.id, upload, bytes)).toThrow('This file was deleted');
  rmSync(root, { recursive: true, force: true });
});

test('a conversation deleted while its file is read leaves nothing behind', async () => {
  const root = join(tmpdir(), `ovh-files-${crypto.randomUUID()}`);
  const files = new AttachmentFiles(root, { maxBytes: 100, mediaTypes: ['application/pdf'] });
  const { session, file } = setup();
  files.keep(session, file.id, upload, bytes);
  const reading = files.extract(session, file.id);
  files.remove(session);
  await reading;
  expect(existsSync(join(root, session))).toBe(false);
  rmSync(root, { recursive: true, force: true });
});

test('a typed turn sends no file that one of its own steps deleted', async () => {
  const s = setup();
  const files = stored();
  files.keep(s.session, s.file.id, upload, bytes);
  const message = {
    id: parseId('txt', s.ids.next('txt')),
    conversationId: s.store.session(s.session).conversationId,
    input: { text: 'Read it', attachments: [s.file.id] as [typeof s.file.id] },
    state: 'running' as const,
  };
  s.store.typed.put(s.session, message);
  const entry = s.store.transcript(s.session, {
    role: 'user',
    text: 'Read it',
    origin: 'typed',
    hearing: 'received',
    typedMessageId: message.id,
  })!;
  s.store.conversations.rememberModelAttachments(s.session, entry.sequence, [s.file.id]);
  const context = new TypedContext({
    store: s.store,
    session: s.session,
    files,
    now: () => '2026-12-10T12:00:00.000Z',
  });
  const sent: number[] = [];
  const done = { text: '', toolCalls: [], finish: 'stop' as const };
  const plain = context.turn(
    { turn: (input) => (sent.push(input.attachments!.length), Promise.resolve(done)) },
    message,
    'UTC',
  );
  const lazy = context.turn(
    {
      turn: () => Promise.resolve(done),
      turnWithAttachments: (_, __, ___, sources) => (
        sent.push(sources.length),
        Promise.resolve(done)
      ),
    },
    message,
    'UTC',
  );
  const step = () => new AbortController().signal;
  await plain({} as never, step(), () => {});
  files.discard(s.session, s.file.id);
  await plain({} as never, step(), () => {});
  await lazy({} as never, step(), () => {});
  expect(sent).toEqual([1, 0, 0]);
  s.store.close();
});

test('the model deletes a file, and its line says that a file is gone', () => {
  const s = setup();
  expect(s.tool({ action: 'delete', ...none, id: s.artifact.id })).toMatchObject({
    state: 'deleted',
  });
  const [line] = s.store.conversations.history(s.session);
  expect(line).toMatchObject({
    text: 'A file of this conversation was deleted.',
    toolEvent: { artifactDeleted: true, fileDeleted: true },
  });
  s.store.close();
});
