import { expect, test } from 'bun:test';
import { artifactTool } from '../../packages/agents/src/artifact';
import { changedRange, replacePassages } from '../../packages/core/src/artifact/edits';
import { artifactPorts } from '../../packages/server/src/bootstrap/artifacts';
import type { Artifact, ArtifactInput } from '@ovh/core/contracts';
import { harness } from './helpers';

/** Umlauts, an emoji, Markdown marks and Windows line ends that a change must leave alone. */
const text = '# Grüße 🌳\r\n\r\n**Twelve** trees, 35 °C.\n\n- shade\n- shade and water\n';

test('only the named passages change, everything else stays character for character', () => {
  const made = replacePassages(text, [
    { old: 'water', new: 'a bench 🪑' },
    { old: 'Twelve', new: 'Zwölf' },
  ]);
  const expected = text.replace('water', 'a bench 🪑').replace('Twelve', 'Zwölf');
  expect(made).toMatchObject({ text: expected });
  const { ranges } = made as { ranges: { start: number; end: number }[] };
  expect(ranges.map(({ start, end }) => expected.slice(start, end))).toEqual([
    'Zwölf',
    'a bench 🪑',
  ]);
  // Each passage is found in the text as it was, so one edit cannot create work for another.
  expect(
    replacePassages('a b', [
      { old: 'a', new: 'b' },
      { old: 'b', new: 'c' },
    ]),
  ).toMatchObject({
    text: 'b c',
  });
  expect(replacePassages('ab', [{ old: 'a', new: 'a' }])).toEqual({ text: 'ab', ranges: [] });
  expect(replacePassages('ab', [{ old: 'a', new: '' }])).toEqual({
    text: 'b',
    ranges: [{ start: 0, end: 0 }],
  });
});

test('a passage that is missing, repeated or shared refuses every replacement', () => {
  const refused = (...edits: { old: string; new: string }[]) => replacePassages(text, edits);
  const good = { old: 'Twelve', new: 'Ten' };
  expect(refused(good, { old: 'oak', new: 'x' })).toEqual({
    problem: { code: 'text_not_found', edit: 2 },
  });
  expect(refused(good, { old: 'shade', new: 'x' })).toEqual({
    problem: { code: 'ambiguous_text', edit: 2, count: 2 },
  });
  expect(replacePassages('aaa', [{ old: 'aa', new: 'x' }])).toEqual({
    problem: { code: 'ambiguous_text', edit: 1, count: 2 },
  });
  expect(refused({ old: 'Twelve** trees', new: 'x' }, { old: 'trees, 35', new: 'y' })).toEqual({
    problem: { code: 'overlapping_edits', edit: 2 },
  });
  expect(refused({ old: '', new: 'x' })).toEqual({ problem: { code: 'empty_old', edit: 1 } });
});

test('the changed part of a whole new text lies between what both share', () => {
  expect(changedRange('one two three', 'one 2 three')).toEqual({ start: 4, end: 5 });
  expect(changedRange('abc', 'abcabc')).toEqual({ start: 3, end: 6 });
  expect(changedRange('abcabc', 'abc')).toEqual({ start: 3, end: 3 });
  expect(changedRange('', 'new')).toEqual({ start: 0, end: 3 });
});

function setup(initial = text) {
  const { store } = harness();
  const session = store.create('/work').id;
  const call = (fields: Partial<ArtifactInput> & Pick<ArtifactInput, 'action'>) =>
    artifactTool(artifactPorts(store, session), {
      id: null,
      title: null,
      text: null,
      edits: null,
      revision: null,
      result_id: null,
      offset: null,
      ...fields,
    }) as Record<string, unknown>;
  const id = call({ action: 'open', title: 'Draft', text: initial }).artifactId as string;
  const held = () => store.record(id) as Artifact;
  return { store, session, call, id, held };
}

test('an edit keeps the version before it and undo restores that exactly, once', () => {
  const { call, id, held } = setup();
  const edits = [{ old: 'Twelve', new: 'Ten' }];
  expect(call({ action: 'edit', id, revision: 1, edits })).toEqual({ artifactId: id, revision: 2 });
  expect(held().data).toMatchObject({
    text: text.replace('Twelve', 'Ten'),
    previous: text,
    changedBy: { kind: 'model' },
  });
  expect(call({ action: 'undo', id, revision: 2 })).toEqual({ artifactId: id, revision: 3 });
  expect(held().data.text).toBe(text);
  expect(held().data).not.toHaveProperty('previous');
  expect(call({ action: 'undo', id, revision: 3 })).toMatchObject({
    status: 'failed',
    code: 'nothing_to_undo',
    text,
    revision: 3,
  });
});

test('a whole new text replaces the old one, and the same text changes nothing', () => {
  const { store, call, id, held } = setup('one two');
  expect(call({ action: 'edit', id, revision: 1, text: 'one 2' })).toMatchObject({ revision: 2 });
  expect(held().data).toMatchObject({ previous: 'one two', lastEdits: [{ start: 4, end: 5 }] });
  const before = store.watermark();
  expect(call({ action: 'edit', id, revision: 2, text: 'one 2' })).toEqual({
    artifactId: id,
    revision: 2,
  });
  expect(store.watermark()).toBe(before);
  expect(held().data.previous).toBe('one two');
});

test('a refused change leaves the text and hands back what it is now', () => {
  const { store, call, id, held } = setup();
  call({ action: 'edit', id, revision: 1, edits: [{ old: 'Twelve', new: 'Ten' }] });
  const before = store.watermark();
  const stale = call({ action: 'edit', id, revision: 1, edits: [{ old: 'Ten', new: 'Two' }] });
  expect(stale).toMatchObject({
    status: 'failed',
    code: 'stale_revision',
    revision: 2,
    text: held().data.text,
    nextOffset: null,
  });
  expect(
    call({ action: 'edit', id, revision: 2, edits: [{ old: 'shade', new: 'x' }] }),
  ).toMatchObject({
    code: 'ambiguous_text',
    count: 2,
    error:
      'Edit 1: old occurs more than once; include more of the surrounding text. Nothing was changed.',
  });
  expect(call({ action: 'undo', id, revision: 1 }).code).toBe('stale_revision');
  for (const wrong of [
    { action: 'edit', id, edits: [] },
    { action: 'edit', id, revision: 2 },
    { action: 'edit', id, revision: 2, edits: [] },
    { action: 'edit', id, revision: 2, edits: [], text: 'x' },
    { action: 'edit', revision: 2, text: 'x' },
    { action: 'undo', id },
  ] as Parameters<typeof call>[0][])
    expect(call(wrong).code).toBe('invalid_arguments');
  expect(call({ action: 'undo', id: 'art_00000000000000000000000000', revision: 1 }).code).toBe(
    'not_found',
  );
  expect(store.watermark()).toBe(before);
});

test('a refused change to a long text returns its first page', () => {
  const long = 'A tree and a path. '.repeat(2000);
  const { call, id } = setup(long);
  expect(call({ action: 'edit', id, revision: 9, text: 'x' })).toMatchObject({
    text: long.slice(0, 16_000),
    nextOffset: 16_000,
  });
});

test('editing and undoing never open a closed text', () => {
  const { store, session, call, id, held } = setup();
  call({ action: 'close', id });
  call({ action: 'edit', id, revision: 1, text: 'New' });
  expect(held()).toMatchObject({ state: 'closed', data: { text: 'New' } });
  call({ action: 'undo', id, revision: 2 });
  expect(held()).toMatchObject({ state: 'closed', data: { text } });
  expect(store.artifacts.current(session)).toBeUndefined();
});
