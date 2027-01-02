/** A text that is written: what the user types, what it is about and where it lies. */
import { expect, test } from 'bun:test';
import { mergeTexts, type Artifact } from '@ovh/core/contracts';
import { canvas, user } from './canvas-helper';

test.each([
  ['a change elsewhere stays', 'a\nb\nc', 'a\nb typed\nc', 'A\nb\nc', 'A\nb typed\nc'],
  ['on the same line mine count', 'a\nb', 'a\nb mine', 'a\nb theirs', 'a\nb mine'],
  ['both append', '1. one', '1. one\n2. mine', '1. one\n2. theirs', '1. one\n2. theirs\n2. mine'],
  ['both append the same', 'a', 'a\nb', 'a\nb', 'a\nb'],
  ['a lost answer doubles nothing', 'a', 'a\nfoo bar', 'a\nfoo', 'a\nfoo bar'],
  ['they insert above my edit', 'a\nb', 'a\nbee', 'new\na\nb', 'new\na\nbee'],
  ['they delete what I left', 'a\nb\nc', 'a\nb\nc!', 'a\nc', 'a\nc!'],
  ['they delete what I changed', 'a\nb', 'a\nb!', 'a', 'a\nb!'],
  ['they rewrite while I add at the end', 'a\nb', 'a\nb\nmine', 'A\nb', 'A\nb\nmine'],
  ['nothing of theirs', 'a', 'a mine', 'a', 'a mine'],
  ['nothing of mine', 'a', 'a', 'theirs', 'theirs'],
])('%s', (_, base, mine, theirs, merged) => {
  expect(mergeTexts(base, mine, theirs)).toBe(merged);
});

test('every line that the writer added is there, whatever else changed', () => {
  let seed = 7;
  const next = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  const edit = (lines: string[], tag: string) => {
    const made = [...lines];
    for (let round = 0; round < 4; round++) {
      const at = next(made.length + 1);
      if (next(3) === 0) made.splice(at, 1);
      else made.splice(at, next(2), `${tag}${round}`);
    }
    return made;
  };
  for (let run = 0; run < 400; run++) {
    const base = Array.from({ length: next(6) + 1 }, (_, at) => `line${at}`);
    const mine = edit(base, 'mine');
    const merged = mergeTexts(base.join('\n'), mine.join('\n'), edit(base, 'theirs').join('\n'));
    const lines = merged.split('\n');
    for (const line of mine.filter((one) => one.startsWith('mine'))) expect(lines).toContain(line);
  }
});

function home() {
  const made = canvas();
  made.store.workspace.followPreview(() => true);
  const bench = () => made.run({ action: 'list', class: 'bench' }, user).items;
  return { ...made, bench };
}

function called() {
  const made = home();
  const { store } = made;
  const session = store.create('/project').id;
  store.voice.calls.start(session, 'call-1', made.now());
  const write = (id: string, kind: 'model' | 'user' | 'client') =>
    store.artifacts.create(session, {
      id: id as Artifact['id'],
      title: 'Thoughts',
      text: '1. one',
      changedBy: { kind },
    });
  const presented = () =>
    store.workspace
      .feed(0)
      .map((event) => event as unknown as { type: string; data: unknown })
      .filter(({ type }) => type === 'canvas.present')
      .map(({ data }) => data);
  return { ...made, session, write, presented };
}

const art = (n: number) => `art_${String(900 + n).padStart(26, '0')}`;

test('a text that the model starts in a call lies on the workbench and is shown once', () => {
  const { write, bench, presented, store, run, text } = called();
  const placed = text('Placed');
  run({ action: 'open', class: 'bench', ref: placed, x: 0, y: 0 }, user);
  const made = write(art(1), 'model');
  const [hand, own] = [placed, made.id].map((ref) => bench().find((item) => item.ref === ref)!);
  expect(hand!.views[0]).toMatchObject({ x: 0, y: 0 });
  expect(own!.views.find((view) => view.class === 'bench')).toMatchObject({ w: 3800, h: 4600 });
  expect(own!.views.every((view) => !('by' in view))).toBe(true);
  store.artifacts.change(made, { revision: 1, text: '1. two' }, { kind: 'model' });
  expect(presented()).toEqual([
    { action: 'focus', screen: 'call', ref: made.id, reason: 'discussed' },
  ]);
  // It stays after the call.
  store.voice.calls.finish(made.sessionId, 'call-1', 0);
  expect(bench().map((item) => item.ref)).toContain(made.id);
});

test('outside a call, and from another sender, a text keeps to the inbox', () => {
  const { write, bench, presented, store, session, now } = called();
  write(art(1), 'client');
  store.voice.calls.finish(session, 'call-1', now());
  write(art(2), 'model');
  expect(bench()).toEqual([]);
  expect(presented()).toEqual([]);
  write(art(3), 'user');
  expect(bench().map((item) => item.ref)).toEqual([art(3)]);
  expect(presented()).toEqual([]);
});

test('a text names what it is about with the version it has then', () => {
  const { store, text } = called();
  const ref = text('Plan');
  const decision = store.workspace.decisions.put(
    '/project',
    { key: 'tiles', question: 'Which tiles?' },
    { principal: 'planner', name: 'planner' },
  ).decision.id;
  const subjects = store.workspace.subjects('/project', [decision, ref, 'upl_1', 'week#1']);
  expect(subjects).toEqual([
    { ref: decision, revision: 1 },
    { ref, revision: 1 },
    { ref: 'upl_1' },
    { ref: 'week#1' },
  ]);
});

test('the user writes on the text that they had, and one step takes it back', () => {
  const { store, text } = home();
  const id = text('Plan');
  const artifacts = store.artifacts;
  const found = () => artifacts.get(store.session(store.record(id)!.sessionId).id, id)!;
  const start = found().data.text;
  artifacts.change(found(), { revision: 1, text: `${start}\nfrom the model` }, { kind: 'model' });
  const { artifact } = artifacts.write(found(), { base: start, text: `typed\n${start}` });
  expect(artifact.data).toMatchObject({
    text: `typed\n${start}\nfrom the model`,
    revision: 3,
    changedBy: { kind: 'user' },
  });
  expect(artifacts.undo(found(), 3, { kind: 'user' }).artifact.data.text).toBe(
    `${start}\nfrom the model`,
  );
});
