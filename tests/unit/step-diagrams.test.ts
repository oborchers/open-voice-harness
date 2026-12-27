import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSteps, type Steps } from '@ovh/core/contracts';
import { findSpot } from '@ovh/core';
import type { ArtifactData } from '@ovh/core/contracts';
import {
  diagramArrows,
  diagramRows,
  routeArrows,
  stepState,
  type Box,
} from '../../apps/web/ui/steps-layout';

const nodes = { a: 'Alpha', b: 'Beta', c: 'Gamma' };
const block = (value: unknown) => JSON.stringify(value);
const problem = (value: unknown) => {
  const read = parseSteps(typeof value === 'string' ? value : block(value));
  return 'problem' in read ? read.problem : undefined;
};
const drawn = (value: unknown) => parseSteps(block(value)) as Steps;
const step = (fields: Record<string, unknown> = {}) => ({ title: 'One', ...fields });

test('reads nodes in order and the arrows of each step with their names', () => {
  const read = drawn({ nodes, steps: [step({ flows: ['a>b: ask', 'b > c'], text: ' Why ' })] });
  expect(read.nodes.map(({ id }) => id)).toEqual(['a', 'b', 'c']);
  expect(read.steps[0]).toEqual({
    title: 'One',
    text: 'Why',
    flows: [
      { key: 'a>b', from: 'a', to: 'b', label: 'ask' },
      { key: 'b>c', from: 'b', to: 'c' },
    ],
    focus: [],
    off: [],
  });
});

test('names the first thing that is wrong and the step it is in', () => {
  const many = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, n) => [`n${n}`, 'x']));
  const cases: [unknown, RegExp][] = [
    ['{', /not valid JSON/],
    [[], /The block is not an object/],
    [{ nodes, steps: [step()], title: 'x' }, /no field "title"/],
    [{ nodes: { a: 'A' }, steps: [step()] }, /2 to 8/],
    [{ nodes: many(9), steps: [step()] }, /2 to 8/],
    [{ nodes: { a: 'A', '1': 'B' }, steps: [step()] }, /Node ID "1"/],
    [{ nodes: { a: 'x'.repeat(41), b: 'B' }, steps: [step()] }, /longer than 40/],
    [{ nodes, steps: [] }, /at least one step/],
    [{ nodes, steps: Array.from({ length: 13 }, () => step()) }, /more than 12/],
    [{ nodes, steps: [step(), {}] }, /Step 2: the title is missing/],
    [{ nodes, steps: [step({ title: 'x'.repeat(81) })] }, /longer than 80/],
    [{ nodes, steps: [step({ text: 'x'.repeat(301) })] }, /longer than 300/],
    [{ nodes, steps: [step({ flow: ['a>b'] })] }, /Step 1 has no field "flow"/],
    [{ nodes, steps: [step({ flows: Array(5).fill('a>b') })] }, /more than 4/],
    [{ nodes, steps: [step({ flows: ['a-b'] })] }, /not "from>to"/],
    [
      { nodes, steps: [step(), step(), step({ flows: ['a>d'] })] },
      /Step 3: flow "a>d" names no node "d"/,
    ],
    [{ nodes, steps: [step({ flows: ['a>a'] })] }, /to itself/],
    [{ nodes, steps: [step({ flows: ['a>b: ask', 'a > b: confirm'] })] }, /two flows go "a>b"/],
    [{ nodes, steps: [step({ flows: [`a>b: ${'x'.repeat(41)}`] })] }, /longer than 40/],
    [{ nodes, steps: [step({ focus: ['d'] })] }, /"focus" names no node "d"/],
    [{ nodes, steps: [step({ off: 'a' })] }, /"off" is not a list/],
  ];
  for (const [value, wanted] of cases) expect(problem(value)).toMatch(wanted);
});

test('the examples that senders read can be drawn', () => {
  const root = join(import.meta.dir, '../..');
  const tools = JSON.parse(readFileSync(join(root, 'schemas/runtime.json'), 'utf8')) as object;
  const description = /Example block content: (\{.*?\]\})"/.exec(JSON.stringify(tools))![1]!;
  expect(problem(JSON.parse(`"${description}"`) as string)).toBeUndefined();
  for (const file of ['skills/ovh/SKILL.md', 'docs/conversations-api.md']) {
    const found = /```ovh-steps\n([\s\S]*?)```/.exec(readFileSync(join(root, file), 'utf8'));
    expect(problem(found![1]!)).toBeUndefined();
  }
});

const data = (text: string): ArtifactData => ({
  title: 'T',
  text,
  revision: 1,
  changedBy: { kind: 'model' },
  updatedAt: '2026-12-27T10:00:00.000Z',
});
const diagram = block({ nodes, steps: [step(), step()] });
const text = [
  '# Plan',
  'same words',
  '## The **way** there',
  'same words',
  '```ovh-steps',
  diagram,
  '```',
  '## Twice',
  '## Twice',
].join('\n\n');

test('finds a heading by its words, else a passage that occurs exactly once', () => {
  const at = (words: string) => findSpot(data(text), { at: words });
  const part = (spot: ReturnType<typeof at>) =>
    'range' in spot && spot.range ? text.slice(spot.range.start, spot.range.end) : spot;
  expect(part(at('The way there'))).toBe('## The **way** there');
  expect(part(at('**way**'))).toBe('**way**');
  expect(at('nowhere')).toEqual({ place: 'text_not_found' });
  expect(at('same words')).toEqual({ place: 'ambiguous_text', count: 2 });
  expect(at('Twice')).toEqual({ place: 'ambiguous_text', count: 2 });
});

test('a step leads to the diagram, one past the end nowhere', () => {
  const spot = findSpot(data(text), { step: 2 });
  expect(spot).toMatchObject({ step: 2 });
  const { range } = spot as { range: { start: number; end: number } };
  expect(text.slice(range.start, range.end)).toStartWith('```ovh-steps');
  expect(findSpot(data(text), { step: 3 })).toEqual({ place: 'no_step', count: 2 });
  expect(findSpot(data('plain'), { step: 1 })).toEqual({ place: 'no_step', count: 0 });
  const file = { ...data(text), file: {} as NonNullable<ArtifactData['file']> };
  expect(findSpot(file, { step: 1 })).toEqual({ place: 'view_only' });
});

test('a dropped node stays dropped until it is named again, and a new one is fresh once', () => {
  const read = drawn({
    nodes,
    steps: [
      step({ flows: ['a>b'] }),
      step({ off: ['b'] }),
      step({ focus: ['c'] }),
      step({ flows: ['c>b'] }),
    ],
  });
  expect([...stepState(read, 0).appeared]).toEqual(['a', 'b']);
  expect([...stepState(read, 2).off]).toEqual(['b']);
  expect([...stepState(read, 2).fresh]).toEqual(['c']);
  expect([...stepState(read, 3).off]).toEqual([]);
  expect([...stepState(read, 3).fresh]).toEqual([]);
  expect([...stepState(read, 3).arrows]).toEqual(['a>b', 'c>b']);
});

const ids = (count: number) => Array.from({ length: count }, (_, n) => `n${n}`);
const flow = (from: string, to: string) => ({ key: `${from}>${to}`, from, to });

test('puts later nodes lower and never more side by side than fit', () => {
  const chain = ids(4)
    .slice(1)
    .map((id, n) => flow(`n${n}`, id));
  expect(diagramRows(ids(4), chain, 2)).toEqual([['n0'], ['n1'], ['n2'], ['n3']]);
  const fan = ids(8)
    .slice(1)
    .map((id) => flow('n0', id));
  const rows = diagramRows(ids(8), fan, 2);
  expect(rows.flat()).toEqual(ids(8));
  expect(rows.map((row) => row.length)).toEqual([1, 2, 2, 2, 1]);
  for (let count = 1; count <= 8; count++)
    expect(diagramRows(ids(count), [], 3).flat()).toEqual(ids(count));
});

/** Boxes as the page lays them out: rows under each other, a row centred. */
function boxes(rows: string[][]): Map<string, Box> {
  return new Map(
    rows.flatMap((row, at) =>
      row.map((id, column): [string, Box] => {
        const x = (360 - (row.length * 150 + (row.length - 1) * 16)) / 2 + column * 166;
        return [id, { x, y: at * 90, width: 150, height: 50, row: at, column }];
      }),
    ),
  );
}

/** Whether a straight part of a path enters the inside of a box. */
function crosses(path: string, box: Box): boolean {
  const points = path
    .split(/[ML]/)
    .slice(1)
    .map((pair) => pair.trim().split(' ').map(Number));
  return points.slice(1).some(([bx, by], at) => {
    const [ax, ay] = points[at]!;
    return Array.from({ length: 101 }, (_, part) => part / 100).some((share) => {
      const x = ax! + (bx! - ax!) * share;
      const y = ay! + (by! - ay!) * share;
      return x > box.x && x < box.x + box.width && y > box.y && y < box.y + box.height;
    });
  });
}

test('no arrow runs through a node, also over several rows and within one', () => {
  const all = ids(8);
  const pairs = all.flatMap((from) => all.filter((to) => to !== from).map((to) => flow(from, to)));
  const rows = [['n0'], ['n1', 'n2'], ['n3', 'n4'], ['n5', 'n6', 'n7']];
  const placed = boxes(rows);
  const routes = routeArrows(pairs, placed, { width: 360, gap: 40 });
  expect(routes.size).toBe(pairs.length);
  for (const { key, from, to } of pairs) {
    const through = [...placed].filter(
      ([id, box]) => id !== from && id !== to && crosses(routes.get(key)!.path, box),
    );
    expect([key, through.map(([id]) => id)]).toEqual([key, []]);
  }
  // There and back lie side by side, also over several rows: no straight part is shared.
  const parts = (key: string) => {
    const points = routes
      .get(key)!
      .path.split(/[ML]/)
      .slice(1)
      .map((pair) => pair.trim());
    return points.slice(1).map((to, at) => [points[at]!, to].sort().join(' - '));
  };
  for (const [there, back] of [
    ['n0>n1', 'n1>n0'],
    ['n0>n5', 'n5>n0'],
    ['n1>n7', 'n7>n1'],
  ] as const)
    expect(parts(there).filter((part) => parts(back).includes(part))).toEqual([]);
});

test('every arrow is drawn once, however often it is used', () => {
  const read = drawn({ nodes, steps: [step({ flows: ['a>b'] }), step({ flows: ['a>b: again'] })] });
  expect(diagramArrows(read).map(({ key }) => key)).toEqual(['a>b']);
});
