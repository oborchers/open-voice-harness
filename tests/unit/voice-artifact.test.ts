import { expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import type { ExternalEnvelope, LiveAdapter } from '@ovh/core/contracts';
import { VoiceArtifactChanges } from '../../packages/server/src/ingress/voice-artifact';
import { harness } from './helpers';

const tick = () => Promise.resolve();
/** Any provider event retries what was refused. */
const next = { type: 'paused', providerGen: 0, observation: 'unknown' } as const;

function setup() {
  const { store, ids } = harness();
  const session = store.create('/work').id;
  const injected: { text: string; mode: string }[] = [];
  let answer: 'accept' | 'reject' | 'throw' = 'accept';
  const live = {
    inject(context: ExternalEnvelope, mode: string) {
      if (answer === 'throw') throw new Error('closed');
      injected.push({ text: context.text, mode });
      return answer === 'accept';
    },
  } as unknown as LiveAdapter;
  const changes = new VoiceArtifactChanges({ store, sessionId: session, live });
  const create = (owner = session, text = 'One') =>
    store.artifacts.create(owner, {
      id: parseId('art', ids.next('art')),
      title: 'Draft',
      text,
      changedBy: { kind: 'model' },
    });
  const user = (text: string) => {
    const current = store.artifacts.current(session)!;
    store.artifacts.change(current, { revision: current.data.revision, text }, { kind: 'user' });
  };
  const undo = () => {
    const current = store.artifacts.current(session)!;
    store.artifacts.undo(current, current.data.revision, { kind: 'user' });
  };
  return {
    store,
    session,
    injected,
    changes,
    create,
    user,
    undo,
    answer: (next: typeof answer) => (answer = next),
  };
}

test('a change by the user reaches the call at once and silently, once', async () => {
  const s = setup();
  s.changes.start();
  s.create();
  await tick();
  expect(s.injected).toHaveLength(0);
  s.user('Two');
  s.user('Three');
  await tick();
  expect(s.injected).toHaveLength(1);
  expect(s.injected[0]!.mode).toBe('silent');
  expect(s.injected[0]!.text).toContain('"text":"Three"');
  expect(s.injected[0]!.text).toContain('"revision":3');
  s.changes.event(next);
  s.changes.start();
  expect(s.injected).toHaveLength(1);
  s.undo();
  await tick();
  expect(s.injected.at(-1)!.text).toContain('"text":"Two"');
});

test('a rejected change is offered again with the current revision', async () => {
  const s = setup();
  s.create();
  s.changes.start();
  s.changes.event(next);
  for (const refusal of ['reject', 'throw'] as const) {
    s.answer(refusal);
    s.user(refusal);
    await tick();
    s.answer('accept');
    s.changes.event(next);
    expect(s.injected.at(-1)!.text).toContain(`"text":"${refusal}"`);
  }
});

test('changes while no connection listens end with the current revision on the next one', async () => {
  const s = setup();
  s.create();
  s.changes.start();
  s.changes.close();
  s.user('Two');
  s.user('Three');
  await tick();
  s.changes.event(next);
  expect(s.injected).toHaveLength(0);
  s.changes.start();
  expect(s.injected).toHaveLength(1);
  expect(s.injected[0]!.text).toContain('"revision":3');
  // A connection that got the text with its brief is not told again.
  s.changes.close();
  s.user('Four');
  s.store.voice.artifactInContext(s.store.artifacts.current(s.session)!.id, 4, 0);
  s.changes.start();
  expect(s.injected).toHaveLength(1);
});

test('a change to a closed text reaches the call and leaves the text closed', async () => {
  const s = setup();
  const artifact = s.create();
  s.changes.start();
  s.store.artifacts.close(artifact);
  s.answer('reject');
  s.store.artifacts.change(artifact, { revision: 1, text: 'Taken back' }, { kind: 'user' });
  await tick();
  s.answer('accept');
  s.changes.event(next);
  expect(s.injected.at(-1)!.text).toContain('"text":"Taken back"');
  expect(s.injected.at(-1)!.text).toContain('"state":"closed"');
  expect(s.store.artifacts.current(s.session)).toBeUndefined();
  const sent = s.injected.length;
  s.changes.event(next);
  s.changes.start();
  expect(s.injected).toHaveLength(sent);
});

test('a closed text written while the provider connection is renewed reaches the next one', () => {
  const s = setup();
  s.changes.start();
  s.changes.close();
  const artifact = s.store.artifacts.create(s.session, {
    id: parseId('art', 'art_00000000000000000000000009'),
    title: 'From an agent',
    text: 'Written meanwhile',
    changedBy: { kind: 'client', name: 'content-agent' },
    closed: true,
  });
  s.changes.start();
  expect(s.injected).toHaveLength(1);
  expect(s.injected[0]!.text).toContain('"text":"Written meanwhile"');
  s.store.voice.artifactInContext(artifact.id, 1, 0);
  s.changes.start();
  expect(s.injected).toHaveLength(1);
});

test('a change in another conversation never reaches this call', async () => {
  const s = setup();
  s.changes.start();
  const other = s.store.create('/work').id;
  const artifact = s.create(other);
  s.store.artifacts.change(artifact, { revision: 1, text: 'Secret' }, { kind: 'user' });
  await tick();
  s.changes.start();
  expect(s.injected).toHaveLength(0);
});
