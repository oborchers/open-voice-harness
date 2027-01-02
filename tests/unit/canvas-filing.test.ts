/** Where a thing belongs can be corrected. The correction stays, whatever its sender says. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'bun:test';
import { Store } from '@ovh/core';
import type { CanvasCommand, DecisionPut, DocumentPut } from '@ovh/core/contracts';
import { agent, canvas, rect, user } from './canvas-helper';
import { clock, digest } from './helpers';

const folder = '/project';
const author = { principal: 'planner', name: 'planner' };

function home() {
  const made = canvas();
  made.store.workspace.followPreview(() => true);
  const { decisions, documents } = made.store.workspace;
  const put = (key: string, extra: Partial<DecisionPut> = {}) =>
    decisions.put(folder, { key, question: `${key}?`, ...extra }, author);
  const sheet = (input: Partial<DocumentPut>) =>
    documents.put(folder, { text: 'Text', series: 'brief', edition: '1', ...input }, author);
  const list = () => made.run({ action: 'list' }, user);
  const of = (ref: string) => list().items.find((item) => item.ref === ref)!;
  const assign = (command: Partial<CanvasCommand>, caller = user) =>
    made.run({ action: 'assign', ...command }, caller);
  const number = (ref: string) => of(ref).number!;
  const undo = (caller = user) => made.run({ action: 'undo' }, caller);
  const where = (ref: string) => {
    const { topic, area } = of(ref);
    return [topic, area];
  };
  return { ...made, put, sheet, list, of, assign, number, undo, where };
}

test('a thing filed elsewhere stays there when its sender sends it again', () => {
  const { put, assign, number, where, store } = home();
  const sent = { topic: 'Garden', area: 'Business' };
  const { id } = put('hose', sent).decision;
  assign({ item: number(id), topic: 'Home' });
  for (const question of ['hose?', 'A longer hose?']) {
    const again = put('hose', { ...sent, question });
    expect(again.decision.content).toMatchObject({ topic: 'Home', area: 'Business' });
    expect(again.hint).toContain('topic “Home”');
  }
  expect(where(id)).toEqual(['Home', 'Business']);
  expect(store.workspace.decisions.get(folder, id).content.topic).toBe('Home');
});

test('a sender that uses the names as filed gets no hint', () => {
  const { put, assign, number } = home();
  const { id } = put('hose', { topic: 'Garden' }).decision;
  expect(put('hose', { topic: 'Garden' }).hint).toBeUndefined();
  assign({ item: number(id), topic: 'Home' });
  expect(put('hose', { topic: 'home' }).hint).toBeUndefined();
});

test('a new edition of a sheet lands where its series was filed', () => {
  const { sheet, assign, number, where } = home();
  const first = sheet({ topic: 'Garden' }).document;
  assign({ item: number(first.id), topic: 'Home', area: 'Private' });
  const next = sheet({ topic: 'Garden', edition: '2' });
  expect(next.document).toMatchObject({ topic: 'Home', area: 'Private' });
  expect(next.hint).toContain('area “Private”');
  expect(where(next.document.id)).toEqual(['Home', 'Private']);
});

test('only what is filed moves, and each keeps its own place', () => {
  const { put, assign, number, of, undo } = home();
  const ids = ['a', 'b', 'c'].map((key) => put(key, { topic: 'Kitchen' }).decision.id);
  const there = put('d', { topic: 'Home' }).decision.id;
  const before = [ids[0]!, ids[2]!, there].map((id) => rect(of(id)));
  const result = assign({ item: number(ids[1]!), topic: 'Home' });
  expect(result.items.map((item) => item.ref)).toEqual([ids[1]!]);
  expect([ids[0]!, ids[2]!, there].map((id) => rect(of(id)))).toEqual(before);
  expect(rect(of(ids[1]!))).not.toEqual(rect(of(there)));
  undo();
  expect(of(ids[1]!).topic).toBe('Kitchen');
});

test('two topics become one, also for what is sent later under a former name', () => {
  const { put, assign, where, list } = home();
  const trip = put('trip', { topic: 'Holiday', area: 'Private' }).decision.id;
  const train = put('train', { topic: 'Trips', area: 'Business' }).decision.id;
  assign({ from: 'Holiday', topic: 'Trips' });
  assign({ from: 'trips', topic: 'Vacation' });
  const later = put('later', { topic: 'holiday' }).decision.id;
  for (const id of [trip, train, later]) expect(where(id)).toEqual(['Vacation', 'Business']);
  expect(list().topics).toEqual([{ topic: 'Vacation', area: 'Business' }]);
  expect(put('x', {}).topics).toEqual([{ topic: 'Vacation', area: 'Business' }]);
});

test('names given in a circle end where the last one says', () => {
  const { put, assign, where } = home();
  const id = put('a', { topic: 'One' }).decision.id;
  assign({ from: 'One', topic: 'Two' });
  assign({ from: 'Two', topic: 'Three' });
  assign({ from: 'Three', topic: 'One' });
  for (const name of ['One', 'Two', 'Three'])
    expect(put(name, { topic: name }).decision.content.topic).toBe('One');
  expect(where(id)).toEqual(['One', undefined]);
});

test('a topic moves to another area, and undo and redo take that with them', () => {
  const { put, assign, where, undo, run } = home();
  const id = put('a', { topic: 'Garden', area: 'Business' }).decision.id;
  assign({ from: 'Garden', area: 'Private' });
  expect(where(id)).toEqual(['Garden', 'Private']);
  expect(put('b', { topic: 'garden', area: 'Business' }).decision.content.area).toBe('Private');
  undo();
  expect(where(id)).toEqual(['Garden', 'Business']);
  run({ action: 'redo' }, user);
  expect(where(id)).toEqual(['Garden', 'Private']);
});

test('the correction of the user goes before that of an agent, without an error', () => {
  const { put, assign, number, where, undo } = home();
  const id = put('a', { topic: 'Garden' }).decision.id;
  const item = number(id);
  assign({ item, topic: 'Shed' }, agent);
  assign({ item, topic: 'Home' });
  expect(assign({ item, topic: 'Shed' }, agent).hint).toContain('user');
  expect(undo(agent).hint).toContain('user');
  expect(where(id)).toEqual(['Home', undefined]);
  undo();
  expect(where(id)).toEqual(['Shed', undefined]);
  undo(agent);
  expect(where(id)).toEqual(['Garden', undefined]);
});

test('an agent does not turn around what the user joined', () => {
  const { put, assign, where } = home();
  const id = put('a', { topic: 'Holiday' }).decision.id;
  put('b', { topic: 'Trips' });
  assign({ from: 'Holiday', topic: 'Trips' });
  expect(assign({ from: 'Trips', topic: 'Holiday' }, agent).hint).toContain('user');
  assign({ from: 'Trips', area: 'Private' }, agent);
  expect(where(id)).toEqual(['Trips', 'Private']);
});

test('what cannot be filed says why and changes nothing', () => {
  const { put, assign, run } = home();
  put('a', { topic: 'Garden' });
  run({ action: 'open', ref: 'inbox' }, user);
  expect(() => assign({ from: 'Nowhere', topic: 'Home' })).toThrow('There is no topic Nowhere');
  expect(() => assign({ from: 'Garden', topic: 'Garden' })).toThrow('already');
  expect(() => assign({ from: 'Garden' })).toThrow('needs topic or area');
  expect(() => assign({ item: 1 })).toThrow('needs topic');
  expect(() => assign({ topic: 'Home' })).toThrow('either item or from');
  expect(run({ action: 'list' }, user).topics).toEqual([{ topic: 'Garden' }]);
});

test('a correction outlasts a deleted thing, a restart and the start with old data', () => {
  const { put, assign, number, store, db, ids, text, run } = home();
  const draft = text('Draft');
  run({ action: 'open', ref: draft }, user);
  assign({ item: number(draft), topic: 'Garden' });
  assign({ from: 'Garden', topic: 'Home' });
  store.workspace.canvas.release(folder, draft);
  store.workspace.canvas.adopt();
  const again = new Store(db, clock, ids, { digest });
  const { decision } = again.workspace.decisions.put(
    folder,
    { key: 'later', question: 'Later?', topic: 'Garden' },
    author,
  );
  expect(decision.content.topic).toBe('Home');
  expect(put('last', { topic: 'Garden' }).decision.content.topic).toBe('Home');
});

/** The log is the only store of the corrections, so nothing may clear it without keeping them. */
test('nothing in the core deletes from the log of the canvas', () => {
  const core = 'packages/core/src';
  const deleting = (readdirSync(core, { recursive: true }) as string[])
    .filter((name) => name.endsWith('.ts'))
    .filter((name) =>
      /DELETE\s+FROM\s+canvas_commands/i.test(readFileSync(join(core, name), 'utf8')),
    );
  expect(deleting).toEqual([]);
});
