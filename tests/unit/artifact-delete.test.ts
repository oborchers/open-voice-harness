import { expect, test } from 'bun:test';
import { announceText, Messages } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { ArtifactInput, SessionId } from '@ovh/core/contracts';
import { artifactTool } from '../../packages/agents/src/artifact';
import { artifactPorts } from '../../packages/server/src/bootstrap/artifacts';
import { harness } from './helpers';

const none = {
  id: null,
  title: null,
  text: null,
  edits: null,
  revision: null,
  result_id: null,
  offset: null,
};

function setup() {
  const { store, ids } = harness();
  const session = store.create('/work').id;
  const tool = (input: ArtifactInput, id: SessionId = session) =>
    artifactTool(artifactPorts(store, id), input) as Record<string, string>;
  const create = (title: string) =>
    store.artifacts.create(session, {
      id: parseId('art', ids.next('art')),
      title,
      text: `Wording of ${title}`,
      changedBy: { kind: 'model' },
    });
  return { store, ids, session, tool, create };
}

test('the model deletes only texts of its own conversation, and the source result stays', () => {
  const { store, ids, session, tool } = setup();
  const task = parseId('task', ids.next('task'));
  store.putRecord({
    id: task,
    sessionId: session,
    conversationId: store.session(session).conversationId,
    state: 'completed',
    data: {
      agent: 'worker',
      title: 'Draft',
      output: 'The finished result',
      finishedAt: '2026-12-10T12:00:00.000Z',
    },
  });
  const open = { action: 'open', ...none, title: 'Copy', result_id: task } as const;
  const { artifactId } = tool(open);
  const remove = { action: 'delete', ...none, id: artifactId! } as const;

  expect(tool(remove, store.create('/work').id)).toMatchObject({ code: 'not_found' });
  expect(store.artifacts.all(session)).toHaveLength(1);
  expect(tool(remove)).toEqual({ artifactId: artifactId!, state: 'deleted' });
  expect(store.artifacts.all(session)).toEqual([]);
  expect(store.record(task)).toMatchObject({ data: { output: 'The finished result' } });
  expect(tool(remove)).toMatchObject({ code: 'not_found' });
  // A text without any card leaves its line at the end of the conversation.
  const entries = store.conversations.history(session);
  expect(entries.filter(({ toolEvent }) => toolEvent?.artifactDeleted)).toHaveLength(1);
  store.close();
});

test('a stream of another conversation reports the deletion, and no rows of the text', () => {
  const { store, session, create } = setup();
  const elsewhere = store.create('/work').id;
  const text = create('Draft');
  const after = store.watermark();
  store.deleteArtifact(text, 'client');
  const seen = store.events(after, 100, elsewhere, { folder: '/work', conversations: true });
  expect(seen.map(({ type, sessionId }) => [type, sessionId])).toContainEqual([
    'artifact.deleted',
    session,
  ]);
  expect(seen.map(({ type }) => type)).not.toContain('conversation.transcript');
  store.close();
});

test('a waiting announcement of a deleted text is withdrawn without its title', () => {
  const { store, ids, session, create } = setup();
  const { id } = create('Secret plan');
  const messages = new Messages({
    store,
    sessionId: session,
    clock: { now: () => '2026-12-10T12:00:00.000Z' },
    ids,
  } as unknown as ConstructorParameters<typeof Messages>[0]);
  announceText(messages, {
    sender: 'writer',
    text: `New text on screen: "Secret plan" (${id}).`,
    artifactId: id,
    card: { kind: 'tool_result', tool: 'artifact_create', state: 'completed', artifactId: id },
  });
  store.deleteArtifact(store.artifacts.get(session, id)!, 'user');
  const [notice] = store.messages(session);
  expect(notice!.state).toBe('withdrawn');
  expect(JSON.stringify([notice, store.conversations.history(session)])).not.toContain('Secret');
  store.close();
});

test('a recording that finishes after the deletion is not kept for the next call', () => {
  const { store, session, create } = setup();
  const finish = store.conversations.beginRecording(session);
  store.deleteArtifact(create('Draft'), 'user');
  finish(() => ({
    id: 'recording',
    signature: 'signature',
    overrides: [],
    contextTokens: 1,
    through: 0,
    missing: [],
    finalizedAt: 0,
  }));
  expect(store.conversations.recording(session)).toBeUndefined();
  store.close();
});

test('the wording leaves the calls that carried it, also the one that created the text', () => {
  const { store, ids, session, create } = setup();
  const text = create('Created');
  const call = (input: Record<string, string>, result?: object) => {
    const id = parseId('call', ids.next('call'));
    const data = { scope: 'live:1', providerCallId: id, providerGen: 0, name: 'artifact', input };
    store.putRecord({ id, sessionId: session, state: 'running', data });
    const envelope = { id, source: 'tool:artifact', kind: 'tool', time: '2026-12-10T12:00:00Z' };
    store.putRecord({
      id,
      sessionId: session,
      state: result ? 'succeeded' : 'unknown',
      data: result ? { ...data, result: { ...envelope, text: JSON.stringify(result) } } : data,
    });
    return id;
  };
  // A create names its text only in its result, and a lost call never got one.
  const created = call(
    { action: 'open', title: 'Created', text: 'Wording of Created' },
    { result: { artifactId: text.id } },
  );
  const lost = call({ action: 'edit', id: text.id, text: 'Wording of Created, again' });
  const other = call({ action: 'open', title: 'Other', text: 'Stays' }, { result: {} });

  store.deleteArtifact(text, 'model');

  const kept = store.calls(session);
  expect(kept.map(({ id }) => id)).toEqual([created, lost, other]);
  expect(JSON.stringify(kept.slice(0, 2))).not.toContain('Wording');
  expect(JSON.stringify(kept[2])).toContain('Stays');
  const entries = store.conversations.history(session);
  expect(JSON.stringify(entries)).not.toContain('Wording');
  expect(entries.filter(({ toolEvent }) => toolEvent?.artifactDeleted)).toHaveLength(1);
  store.close();
});

test('an announcement that was already heard keeps its state', () => {
  const { store, ids, session, create } = setup();
  const text = create('Heard');
  const id = parseId('msg', ids.next('msg'));
  store.putRecord({
    id,
    sessionId: session,
    state: 'accepted',
    data: {
      type: 'notify',
      sender: 'writer',
      principal: 'runtime',
      priority: 'pause',
      text: 'New text on screen: "Heard".',
      originId: text.id,
      createdAt: '2026-12-10T12:00:00.000Z',
    },
  });
  store.deleteArtifact(text, 'user');
  expect(store.record(id)).toMatchObject({
    state: 'accepted',
    data: { text: 'A text of this conversation was deleted.' },
  });
  store.close();
});
