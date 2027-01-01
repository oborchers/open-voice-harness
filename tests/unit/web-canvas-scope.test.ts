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
  const place = scope.placing(all);
  expect(all.map(place).map(({ area }) => area)).toEqual([
    'Business',
    'Private',
    'Private',
    undefined,
    undefined,
  ]);
  expect(scope.inScope(place(all[2]!), { area: 'private' })).toBe(true);
  expect(scope.inScope(place(all[2]!), { area: 'Private', topic: 'Fair' })).toBe(true);
  expect(scope.inScope(place(all[3]!), { topic: 'Garden' })).toBe(true);
  expect(scope.inScope(place(all[4]!), { topic: '' })).toBe(true);
  expect(scope.inScope(place(all[0]!), { topic: 'Fair' })).toBe(false);
});

test('the overview has one line for each area and topic, in the order of their first arrival', () => {
  const all = [
    decision(3, { area: 'Private' }),
    decision(1, { topic: 'Garden' }),
    decision(2, { area: 'Private', topic: 'Kitchen' }, { state: 'answered' }),
  ];
  const { areas, topics } = scope.overview(all, now);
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
