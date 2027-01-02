/** The lines of the overview for what only lies there to be read. */
import { expect, test } from 'bun:test';
import { overview, withTexts } from '../../apps/web/ui/canvas/scope';

test('an area or topic with texts alone has a line, and no number changes', () => {
  const waiting = overview([
    { id: 'a', area: 'Business', topic: 'Fair', created_at: '1', waiting: true },
  ]);
  const found = withTexts(waiting, [
    { area: 'business', topic: 'fair' },
    { area: 'Business', topic: 'Website' },
    { area: 'Private', topic: 'Roof' },
    { area: undefined, topic: 'Loose' },
  ]);
  expect(
    found.areas.map(({ name, count, topics }) => [name, count, topics.map((one) => one.name)]),
  ).toEqual([
    ['Business', 1, ['Fair', 'Website']],
    ['Private', 0, ['Roof']],
  ]);
  expect(found.topics.map((one) => one.name)).toEqual(['Loose']);
  expect(waiting.areas[0]!.topics).toHaveLength(1);
});
