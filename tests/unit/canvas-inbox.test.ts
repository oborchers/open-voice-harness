/** What the composition puts into the inbox of the canvas, and what it announces. */
import { expect, test } from 'bun:test';
import type { Artifact, ArtifactId, FolderEvent } from '@ovh/core/contracts';
import { canvas, user } from './canvas-helper';

function watched() {
  const made = canvas();
  let on = true;
  made.store.workspace.followPreview(() => on);
  const events: FolderEvent[] = [];
  made.store.workspace.subscribe((event) => events.push(event));
  const artifact = (id: ArtifactId): Artifact => made.store.artifacts.get(made.session().id, id)!;
  return {
    ...made,
    artifact,
    events,
    preview: (enabled: boolean) => void (on = enabled),
    write: (id: ArtifactId, text: string) =>
      made.store.artifacts.change(
        artifact(id),
        { revision: artifact(id).data.revision, text },
        { kind: 'user' },
      ),
    list: () => made.run({ action: 'list' }, user),
  };
}

test('a new artifact waits in the inbox with a number', () => {
  const { text, list, run } = watched();
  const ref = text('Plan');
  expect(list().items).toMatchObject([
    { ref, number: 1, title: 'Plan', sender: 'planner', on_canvas: false },
  ]);
  expect(list().counts).toEqual({ canvas: 0, inbox: 1, shelf: 0 });
  expect(run({ action: 'list', since: 0 }, user).changes).toMatchObject([
    { action: 'receive', author: 'planner' },
  ]);
});

test('an artifact of an unnamed writer enters under the kind of writer', () => {
  const { store, session, text, run } = watched();
  text();
  const id = `art_${'9'.repeat(26)}` as ArtifactId;
  const made = { id, title: 'Note', text: '', changedBy: { kind: 'model' as const } };
  store.artifacts.create(session().id, made);
  expect(run({ action: 'list', since: 0 }, user).changes?.map(({ author }) => author)).toEqual([
    'planner',
    'model',
  ]);
});

test('with the preview off nothing enters, also not later', () => {
  const { store, text, list, preview, write } = watched();
  preview(false);
  const ref = text();
  preview(true);
  write(ref, 'changed');
  expect(list().items).toEqual([]);
  // A store whose server never said anything about the preview takes nothing either.
  const silent = canvas();
  silent.text();
  expect(silent.run({ action: 'list' }).items).toEqual([]);
  expect(store.workspace.canvas.run('/project', user, { action: 'list' }).items).toEqual([]);
});

test('a change of an artifact on the canvas is announced for the folder', () => {
  const { store, text, run, artifact, events, write } = watched();
  const ref = text();
  const changes = () => events.splice(0).map(({ type, refs }) => [type, ...refs]);
  changes();
  write(ref, 'in the inbox');
  expect(changes()).toEqual([]);
  const [item] = run({ action: 'open', ref }, user).items;
  changes();
  write(ref, 'on the canvas');
  expect(changes()).toEqual([['canvas.changed', item!.id]]);
  // Seeing and closing a text changes nothing that a window shows.
  store.artifacts.seen(artifact(ref), artifact(ref).data.revision);
  store.artifacts.close(artifact(ref));
  expect(changes()).toEqual([]);
});
