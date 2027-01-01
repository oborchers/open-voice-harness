/** Documents of a working folder: issues of a series, finishing and what they name. */
import { expect, test } from 'bun:test';
import { DocumentMissing } from '@ovh/core';
import type { DocumentPut } from '@ovh/core/contracts';
import { canvas, desk, rect, user } from './canvas-helper';

const folder = '/project';
const chief = { principal: 'agent-a', name: 'chief' };
const other = { principal: 'agent-b', name: 'shop' };
const brief: DocumentPut & { series: string; edition: string } = {
  series: 'morning-brief',
  edition: '2027-01-02',
  title: 'Morning briefing',
  text: '## Today\n\nThe tiler starts at nine.',
};
const next: typeof brief = { ...brief, edition: '2027-01-03', text: 'Nothing is due.' };

function setup() {
  const base = canvas();
  const { documents, decisions } = base.store.workspace;
  return {
    ...base,
    documents,
    decisions,
    put: (input: DocumentPut, by = chief) => documents.put(folder, input, by).document,
    finish: (edition: string, by: { principal?: string } = chief) =>
      documents.finish(folder, { series: brief.series, edition }, by),
    current: () => documents.list(folder, {}).documents.map(({ edition }) => edition),
    place: (ref: string) => base.run({ action: 'open', ref }, user).items[0]!,
  };
}

test('a new edition replaces the current one and a late finish leaves it alone', () => {
  const { put, finish, current, documents } = setup();
  const first = put(brief);
  expect(first).toMatchObject({ state: 'current', revision: 1, sender: 'chief', refs: [] });
  expect(put(brief)).toEqual(first);
  const second = put(next);
  expect(current()).toEqual([next.edition]);
  expect(finish(brief.edition)).toMatchObject({ id: first.id, state: 'superseded' });
  expect(current()).toEqual([next.edition]);
  expect(finish(next.edition, {})).toMatchObject({ id: second.id, state: 'finished' });
  expect(finish(next.edition).state).toBe('finished');
  expect(current()).toEqual([]);
  expect(documents.list(folder, { series: brief.series }).documents).toMatchObject([
    { id: second.id, state: 'finished' },
  ]);
  expect(
    documents.list(folder, { series: brief.series, edition: brief.edition }).documents,
  ).toMatchObject([{ id: first.id, state: 'superseded' }]);
});

test('a sent old or finished edition opens nothing', () => {
  const { put, finish, current } = setup();
  const first = put(brief);
  put(next);
  expect(put(brief)).toMatchObject({ id: first.id, state: 'superseded' });
  expect(() => put({ ...brief, text: 'Changed' })).toThrow(
    'This issue is superseded. Publish a new edition',
  );
  finish(next.edition);
  expect(put(next).state).toBe('finished');
  expect(() => put({ ...next, title: 'Changed' })).toThrow(
    'This issue is finished. Publish a new edition',
  );
  expect(current()).toEqual([]);
});

test('the same edition changes the current issue and a repeated request runs once', () => {
  const { put } = setup();
  const first = put({ ...brief, request_id: 'one' });
  const changed = put({ ...brief, text: 'Later start.' });
  expect(changed).toMatchObject({ id: first.id, revision: 2, text: 'Later start.' });
  expect(put({ ...brief, request_id: 'one' })).toEqual(first);
});

test('a sender reads, changes and finishes only its own series', () => {
  const { put, documents, finish } = setup();
  const { id } = put(brief);
  expect(() => put(next, other)).toThrow('Another sender uses this series');
  expect(() => documents.get(folder, id, other)).toThrow(DocumentMissing);
  expect(() => finish(brief.edition, other)).toThrow(DocumentMissing);
  expect(() => finish('2027-01-09')).toThrow(DocumentMissing);
  expect(documents.list(folder, {}, other).documents).toEqual([]);
  expect(documents.get(folder, id).state).toBe('current');
  expect(() =>
    documents.finish(folder, { id, series: brief.series, edition: next.edition }, chief),
  ).toThrow('The ID belongs to another issue');
});

test('a new issue waits in the inbox and a finished or replaced one leaves it', () => {
  const { put, finish, run, store } = setup();
  store.workspace.followPreview(() => true);
  const listed = () => run({ action: 'list' }, user).items;
  const first = put(brief);
  expect(first.number).toBe(1);
  expect(listed()).toMatchObject([{ ref: first.id, number: 1, on_canvas: false, sender: 'chief' }]);
  const second = put(next);
  expect(listed()).toMatchObject([{ ref: second.id, number: 1 }]);
  run({ action: 'close', items: [1] }, user);
  expect(put({ ...next, text: 'Changed.' }).revision).toBe(2);
  expect(listed()).toEqual([]);
  const third = put({ ...brief, edition: '2027-01-04' });
  expect(listed()).toMatchObject([{ ref: third.id }]);
  finish('2027-01-04');
  expect(listed()).toEqual([]);
  // Neither a finished nor a replaced issue can be laid out again.
  for (const { id } of [first, second, third])
    expect(() => run({ action: 'open', ref: id }, user)).toThrow();
  expect(listed()).toEqual([]);
});

test('without a title a sheet goes by the name of its series', () => {
  const { put, place } = setup();
  const { series, edition, text } = brief;
  const sheet = put({ series, edition, text });
  expect(sheet.title).toBe(brief.series);
  expect(place(sheet.id).title).toBe(brief.series);
});

test('a sheet needs no series and is finished by its ID', () => {
  const { documents, put, current } = setup();
  const first = put({ text: '## Door code\n\nIt is 4711.' });
  expect(first).toMatchObject({ title: 'Door code', series: first.id, edition: first.id });
  const second = put({ text: 'Another note' });
  expect(current()).toHaveLength(2);
  expect(documents.finish(folder, { id: first.id }, chief).state).toBe('finished');
  expect(documents.get(folder, second.id).state).toBe('current');
  expect(put({ text: '###' }).title).toBe('Sheet');
});

test('without an edition a series gets a new one that the reply names', () => {
  const { put, current, finish, documents } = setup();
  const { series, text } = brief;
  const first = put({ series, text, request_id: 'one' });
  expect(first.edition).toBe(first.id);
  expect(put({ series, text, request_id: 'one' })).toEqual(first);
  const second = put({ series, text });
  expect(current()).toEqual([second.edition]);
  expect(finish(first.edition).state).toBe('superseded');
  expect(() => documents.finish(folder, { series }, chief)).toThrow(
    'Name the id, or series and edition',
  );
});

test('refs follow the state of the decision and only the user sees them resolved', () => {
  const { put, documents, decisions } = setup();
  const { decision } = decisions.put(
    folder,
    { key: 'tiles', form: 'action', question: 'Order the tiles' },
    other,
  );
  const { id, decisions: seen } = put({ ...brief, refs: ['tiles', decision.id, 'later'] });
  expect(seen).toBeUndefined();
  const line = { id: decision.id, question: 'Order the tiles' };
  expect(documents.get(folder, id).decisions).toEqual([
    { ref: 'tiles', ...line, state: 'open' },
    { ref: decision.id, ...line, state: 'open' },
    { ref: 'later' },
  ]);
  decisions.answer(folder, decision.id, { request_id: 'r', revision: 1, kind: 'answer' });
  expect(documents.get(folder, id).decisions?.[0]?.state).toBe('answered');
});

test('a new edition takes the number and place of the old one, and finishing removes it', () => {
  const { put, finish, place, item, run, documents } = setup();
  const first = put(brief);
  expect(first.number).toBeUndefined();
  const placed = place(first.id);
  expect(placed).toMatchObject({ kind: 'document', title: brief.title, sender: 'chief' });
  run({ action: 'move', item: placed.number!, x: 40, y: 20 }, user);
  const where = rect(item(first.id));
  const { seq } = run({ action: 'list' }, user);
  const second = put(next);
  // A reader that only asks for what others changed learns of the new issue.
  expect(run({ action: 'list', since: seq }, user).items.map(({ ref }) => ref)).toEqual([
    second.id,
  ]);
  expect(second.number).toBe(placed.number);
  expect(rect(item(second.id))).toEqual(where);
  expect(desk(item(second.id))).toBeDefined();
  expect(documents.get(folder, first.id).number).toBeUndefined();
  finish(next.edition, {});
  expect(run({ action: 'list' }).items).toEqual([]);
  expect(() => run({ action: 'undo' }, user)).toThrow('There is nothing to take back');
});

test('a closed edition is not brought back by undo once it is replaced', () => {
  const { put, place, run } = setup();
  const first = put(brief);
  const { number } = place(first.id);
  run({ action: 'close', items: [number!] }, user);
  put(next);
  expect(() => run({ action: 'undo' }, user)).toThrow('There is nothing to take back');
  expect(run({ action: 'list' }).items).toEqual([]);
});

test('topics and areas of documents and decisions are offered to both', () => {
  const { documents, decisions, put } = setup();
  put({ ...brief, topic: 'Household', area: 'Private' });
  const asked = decisions.put(
    folder,
    { key: 'tiles', form: 'action', question: 'Order the tiles', topic: 'Kitchen' },
    other,
  );
  expect(asked.topics).toContainEqual({ topic: 'Household', area: 'Private' });
  const { topics } = documents.put(folder, { ...next, topic: 'Household' }, chief);
  expect(topics[0]).toEqual({ topic: 'Household', area: 'Private' });
  expect(topics).toContainEqual({ topic: 'Kitchen' });
});

test('many series are listed in packets and a wrong query is refused', () => {
  const { put, documents } = setup();
  for (let index = 0; index < 101; index++) put({ ...brief, series: `s${index}` });
  const first = documents.list(folder, {});
  expect(first.documents).toHaveLength(100);
  const rest = documents.list(folder, { cursor: first.next! });
  expect(rest.documents.map(({ series }) => series)).toEqual(['s0']);
  expect(rest.next).toBeUndefined();
  expect(() => documents.list(folder, { cursor: 'x' })).toThrow('Invalid cursor');
  expect(() => documents.list(folder, { edition: 'x' })).toThrow('edition needs series');
});
