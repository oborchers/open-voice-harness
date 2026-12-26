import { expect, test } from 'bun:test';
import { artifactRead, conversationId, OperatorInbox } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { ArtifactInput, ExternalEnvelope, LiveAdapter } from '@ovh/core/contracts';
import { artifactTool } from '../../packages/agents/src/artifact';
import { artifactPorts } from '../../packages/server/src/bootstrap/artifacts';
import { VoiceArtifactChanges } from '../../packages/server/src/ingress/voice-artifact';
import { briefRefs, connectionContext } from '../../packages/server/src/ingress/voice-context';
import { clock, harness } from './helpers';

const none = {};
const sent = { kind: 'client', name: 'content-agent' } as const;

function setup() {
  const { store, ids } = harness();
  const session = store.create('/work').id;
  const inbox = new OperatorInbox(store, '/work', clock);
  const receive = (title = 'Draft', text = 'One', closed = false) =>
    store.artifacts.create(session, {
      id: parseId('art', ids.next('art')),
      title,
      text,
      changedBy: sent,
      closed,
    });
  const ports = artifactPorts(store, session);
  const tool = (input: Partial<ArtifactInput> & Pick<ArtifactInput, 'action'>) =>
    artifactTool(ports, { ...none, ...input });
  const unread = () => inbox.status().counts.artifact.unread;
  return { store, ids, session, inbox, receive, tool, unread };
}

test('a text of another sender is one unread entry with title, sender and conversation', () => {
  const s = setup();
  const made = s.receive('Invitation', 'Dear team');
  expect(s.inbox.page('artifact', null).items).toMatchObject([
    {
      kind: 'artifact',
      id: made.id,
      subject: 'Invitation',
      source: 'content-agent',
      preview: 'Dear team',
      time: clock.now(),
      readRevision: 1,
      readState: 'unread',
      origin: { conversationId: conversationId(s.session), untitled: true },
    },
  ]);
  expect(s.inbox.status()).toMatchObject({ unreadCount: 1 });
  expect(s.inbox.detail(made.id, 0)).toMatchObject({ text: 'Dear team' });
});

test('own changes keep it read, and only another sender makes it unread again', () => {
  const s = setup();
  const made = s.receive();
  s.inbox.setRead(made.id, { readState: 'read', readRevision: 1 });
  const mine = s.store.artifacts.change(made, { revision: 1, text: 'Two' }, { kind: 'model' });
  s.store.artifacts.undo(mine.artifact, 2, { kind: 'user' });
  expect(s.unread()).toBe(0);
  expect(s.inbox.page('artifact', null).items).toMatchObject([{ preview: 'One' }]);
  s.store.artifacts.change(made, { revision: 3, text: 'Four' }, sent);
  expect(s.inbox.page('artifact', null).items).toMatchObject([
    { readState: 'unread', readRevision: 4, preview: 'Four' },
  ]);
  expect(() => s.inbox.setRead(made.id, { readState: 'read', readRevision: 1 })).toThrow(
    'Inbox content changed',
  );
});

test('a text that no other sender wrote has no entry', () => {
  const s = setup();
  s.tool({ action: 'open', title: 'Mine', text: 'Wording' });
  expect(s.inbox.page('artifact', null).items).toEqual([]);
  expect(artifactRead(s.store.artifacts.current(s.session)!)).toEqual([]);
});

test('texts page like other entries and can be marked unread and all read', () => {
  const s = setup();
  const made = Array.from({ length: 7 }, (_, n) => s.receive(`Text ${n}`, 'x', true));
  const first = s.inbox.page('artifact', null, 'unread');
  expect(first.items).toHaveLength(5);
  expect(s.inbox.page('artifact', first.nextCursor!, 'unread').items).toHaveLength(2);
  expect(s.inbox.readAll()).toMatchObject({ unreadCount: 0 });
  s.inbox.setRead(made[0]!.id, { readState: 'unread', readRevision: 1 });
  expect(s.unread()).toBe(1);
  s.store.conversations.remove(s.session);
  expect(s.inbox.page('artifact', null).items).toEqual([]);
});

test('the model reading the whole text marks it, a part of a long one does not', () => {
  const s = setup();
  const long = 'A tree and a path. '.repeat(2000);
  const made = s.receive('Long', long, true);
  s.tool({ action: 'open', id: made.id });
  expect(s.unread()).toBe(1);
  // The last page alone is not the text.
  s.tool({ action: 'open', id: made.id, offset: 32_000 });
  expect(s.unread()).toBe(1);
  s.tool({ action: 'open', id: made.id, offset: 16_000 });
  s.tool({ action: 'open', id: made.id, offset: 32_000 });
  expect(s.unread()).toBe(0);
});

test('a refused change hands the model the current text, which counts as read', () => {
  const s = setup();
  const made = s.receive();
  s.tool({ action: 'edit', id: made.id, revision: 9, text: 'Mine' });
  expect(s.unread()).toBe(0);
});

test('an unread choice survives a state brief that repeats the text', () => {
  const s = setup();
  const made = s.receive();
  s.inbox.setRead(made.id, { readState: 'read', readRevision: 1 });
  s.inbox.setRead(made.id, { readState: 'unread', readRevision: 1 });
  s.store.inbox.read.conveyed(s.session, briefRefs(made), 'call_brief');
  expect(s.unread()).toBe(1);
});

function call(answer: () => boolean | void = () => true) {
  const s = setup();
  const contexts: ExternalEnvelope[] = [];
  const live = {
    inject(context: ExternalEnvelope) {
      contexts.push(context);
      return answer();
    },
  } as unknown as LiveAdapter;
  const changes = new VoiceArtifactChanges({ store: s.store, sessionId: s.session, live });
  return { ...s, changes, contexts };
}
const ready = { type: 'ready', providerGen: 0 } as const;

test('an injected text is read once the provider confirms it, by acknowledgment or send', async () => {
  for (const confirm of ['injectAck', 'injectSent'] as const) {
    const s = call();
    s.changes.start();
    s.receive();
    await Promise.resolve();
    expect(s.contexts).toHaveLength(1);
    expect(s.unread()).toBe(1);
    const { id } = s.contexts[0]!;
    s.changes.event(
      confirm === 'injectAck'
        ? { type: confirm, providerGen: 0, id, mode: 'silent' }
        : { type: confirm, providerGen: 0, ids: [id], mode: 'silent' },
    );
    expect(s.unread()).toBe(0);
  }
});

test('a refused or unconfirmed injection leaves the text unread', async () => {
  const s = call(() => false);
  s.changes.start();
  const made = s.receive();
  await Promise.resolve();
  s.changes.event({
    type: 'injectAck',
    providerGen: 0,
    id: `${made.id}_1`,
    mode: 'silent',
  });
  s.changes.event(ready);
  expect(s.unread()).toBe(1);
});

test('the text in the brief of a ready connection is read, a longer one is only named', () => {
  for (const [text, left] of [
    ['Short', 0],
    ['x'.repeat(16_001), 1],
  ] as const) {
    const s = call();
    s.receive('Brief', text);
    s.store.voice.holdBrief(s.session, 0, connectionContext(s.store, s.session).refs);
    s.changes.event(ready);
    expect(s.unread()).toBe(left);
  }
});

test('the brief stands for the text that it carried, not for the one on screen at ready', () => {
  const s = call();
  const carried = s.receive('Carried', 'One');
  s.store.voice.holdBrief(s.session, 0, connectionContext(s.store, s.session).refs);
  const next = s.receive('Next', 'Two');
  s.changes.event(ready);
  expect(s.inbox.detail(carried.id, 0)?.item.readState).toBe('read');
  expect(s.inbox.detail(next.id, 0)?.item.readState).toBe('unread');
});

test('a late confirmation leaves a version that arrived after the injection unread', async () => {
  const s = call();
  s.changes.start();
  const made = s.receive();
  await Promise.resolve();
  s.store.artifacts.change(made, { revision: 1, text: 'Two' }, sent);
  s.changes.event({ type: 'injectAck', providerGen: 0, id: `${made.id}_1`, mode: 'silent' });
  expect(s.unread()).toBe(1);
});
