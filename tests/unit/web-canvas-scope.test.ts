import { expect, test } from 'bun:test';
import * as scope from '../../apps/web/ui/canvas/scope';
import { decision } from './web-canvas-fixtures';

const now = Date.parse('2027-01-01T12:00:00.000Z');

test('a decision without an area takes the one that its topic was last used with', () => {
  const all = [
    decision(1, { area: 'Business', topic: 'Fair' }),
    decision(2, { area: 'Private', topic: 'fair' }),
    decision(3, { topic: 'FAIR' }),
    decision(4, { topic: 'Garden' }),
    decision(5),
  ];
  const found = scope.things(all, [], now);
  const place = (n: number) => scope.placing(found)(found[n]!);
  expect(found.map((_, n) => place(n).area)).toEqual([
    'Business',
    'Private',
    'Private',
    undefined,
    undefined,
  ]);
  expect(scope.inScope(place(2), { area: 'private' })).toBe(true);
  expect(scope.inScope(place(2), { area: 'Private', topic: 'Fair' })).toBe(true);
  expect(scope.inScope(place(3), { topic: 'Garden' })).toBe(true);
  expect(scope.inScope(place(4), { topic: '' })).toBe(true);
  expect(scope.inScope(place(0), { topic: 'Fair' })).toBe(false);
});

test('the overview has one line for each area and topic, in the order of their first arrival', () => {
  const all = [
    decision(3, { area: 'Private' }),
    decision(1, { topic: 'Garden' }),
    decision(2, { area: 'Private', topic: 'Kitchen' }, { state: 'answered' }),
  ];
  const { areas, topics } = scope.overview(scope.things(all, [], now));
  expect(areas.map(({ name, count }) => [name, count])).toEqual([['Private', 1]]);
  expect(areas[0]!.topics.map(({ name, count }) => [name, count])).toEqual([
    ['Kitchen', 0],
    ['Other', 1],
  ]);
  expect(topics.map(({ name, count }) => [name, count])).toEqual([['Garden', 1]]);
  expect(scope.scopeName(areas[0]!.scope)).toBe('Private');
  expect(scope.sameScope(areas[0]!.scope, { area: 'private' })).toBe(true);
  expect(scope.sameScope(areas[0]!.scope, topics[0]!.scope)).toBe(false);
});

test('only many topics are put away, and a chosen part lists seven with what waits first', () => {
  const few = Array.from({ length: 5 }, (_, n) => decision(n, { topic: `Topic ${n}` }));
  const value = (all: typeof few) => scope.overview(scope.things(all, [], now));
  expect(scope.crowded(value(few))).toBe(false);
  expect(scope.gathered(value([...few, decision(6, { topic: 'Sixth' })]))).toBe(false);

  const many = Array.from({ length: 10 }, (_, n) =>
    decision(n, { area: 'Private', topic: `Topic ${n}` }, n < 2 ? { state: 'answered' } : {}),
  );
  const found = value(many);
  expect([scope.crowded(found), scope.gathered(found)]).toEqual([true, true]);
  const { topics } = found.areas[0]!;
  const names = (chosen?: scope.Scope) => scope.capped(topics, chosen).map(({ name }) => name);
  expect(names()).toEqual([2, 3, 4, 5, 6, 7, 8].map((n) => `Topic ${n}`));
  expect(names(topics[0]!.scope)).toEqual([0, 2, 3, 4, 5, 6, 7].map((n) => `Topic ${n}`));
  expect(scope.scopeName({})).toBe('Other');
});
