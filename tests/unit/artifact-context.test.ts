import { expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import { connectionContext, voiceContext } from '../../packages/server/src/ingress/voice-context';
import { harness } from './helpers';

function setup() {
  let second = 0;
  const time = { now: () => new Date(Date.UTC(2026, 11, 1, 12, 0, second++)).toISOString() };
  const { store, ids } = harness(undefined, time);
  const session = store.create('/work').id;
  const create = (title: string, closed = true) =>
    store.artifacts.create(session, {
      id: parseId('art', ids.next('art')),
      title,
      text: `Wording of ${title}`,
      changedBy: { kind: 'model' },
      closed,
    });
  const context = (connecting = true) =>
    JSON.parse(
      (connecting ? connectionContext(store, session).content : voiceContext(store, session)).text,
    ) as {
      artifact?: object;
      closedArtifacts?: { id: string; title: string; revision: number; changedBy: object }[];
      closedArtifactsTotal?: number;
    };
  return { store, session, create, context };
}

test('without closed texts the context names nothing more', () => {
  const s = setup();
  expect(Object.keys(s.context())).toEqual(['tasks', 'requests', 'messages', 'calls']);
  const shown = s.create('Shown', false);
  expect(s.context()).toEqual({
    ...s.context(false),
    artifact: {
      id: shown.id,
      title: 'Shown',
      revision: 1,
      changedBy: { kind: 'model' },
      text: 'Wording of Shown',
    },
  });
});

test('closed texts are named without their wording, only when a connection is new', () => {
  const s = setup();
  const closed = s.create('Long list');
  expect(s.context().closedArtifacts).toEqual([
    { id: closed.id, title: 'Long list', revision: 1, changedBy: { kind: 'model' } },
  ]);
  expect(s.context().closedArtifactsTotal).toBeUndefined();
  expect(s.context(false).closedArtifacts).toBeUndefined();
});

test('the ten last written closed texts are named, and the total says there are more', () => {
  const s = setup();
  const made = Array.from({ length: 10 }, (_, index) => s.create(`Text ${index}`));
  expect(s.context().closedArtifacts).toHaveLength(10);
  expect(s.context().closedArtifactsTotal).toBeUndefined();
  made.push(s.create('Text 10'), s.create('Text 11'));
  s.store.artifacts.change(made[0]!, { revision: 1, text: 'New' }, { kind: 'user' });
  const { closedArtifacts, closedArtifactsTotal } = s.context();
  expect(closedArtifacts!.map(({ title }) => title)).toEqual(
    [0, 11, 10, 9, 8, 7, 6, 5, 4, 3].map((index) => `Text ${index}`),
  );
  expect(closedArtifactsTotal).toBe(12);
});
