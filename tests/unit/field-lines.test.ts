import { afterAll, beforeAll, expect, test } from 'bun:test';
import { registerDom, unregisterDom } from './web-dom';
import { lineMeasure, narrowWidth, needsFullWidth } from '../../apps/web/ui/field-lines';

beforeAll(registerDom);
afterAll(unregisterDom);

const ten = (text: string) => text.length * 10;

test('one short line stays between the keys, a line break or a wide line takes the width', () => {
  expect(needsFullWidth('', 100, ten)).toBe(false);
  expect(needsFullWidth('short', 100, ten)).toBe(false);
  expect(needsFullWidth('exactly 10', 100, ten)).toBe(false);
  expect(needsFullWidth('eleven char', 100, ten)).toBe(true);
  expect(needsFullWidth('a\nb', 100, ten)).toBe(true);
  expect(needsFullWidth('\n', 100, ten)).toBe(true);
});

test('an unknown narrow width never switches the layout for a single line', () => {
  expect(needsFullWidth('anything at all', 0, ten)).toBe(false);
  expect(needsFullWidth('anything at all', -5, ten)).toBe(false);
});

test('the narrow width is the row minus its keys, their gaps and the field padding', () => {
  const row = document.createElement('div');
  row.style.columnGap = '4px';
  Object.defineProperty(row, 'clientWidth', { value: 300 });
  for (const width of [44, 44]) {
    const key = document.createElement('div');
    key.dataset['key'] = '';
    Object.defineProperty(key, 'offsetWidth', { value: width });
    row.append(key);
  }
  const other = document.createElement('div');
  Object.defineProperty(other, 'offsetWidth', { value: 99 });
  row.append(other);
  document.body.append(row);
  expect(narrowWidth(row, 24)).toBe(300 - (44 + 4) * 2 - 24);
  row.style.columnGap = '';
  expect(narrowWidth(row, 24)).toBe(300 - 88 - 24);
  row.remove();
});

test('the line width comes from the canvas, or from an estimate without one', () => {
  const field = document.createElement('textarea');
  document.body.append(field);
  const measure = lineMeasure(field);
  expect(measure('abcd')).toBeGreaterThan(0);
  const create = document.createElement.bind(document);
  document.createElement = ((tag: string) => {
    const node = create(tag);
    if (tag === 'canvas') {
      Object.defineProperty(node, 'getContext', {
        value: () => ({ font: '', measureText: (text: string) => ({ width: text.length * 7 }) }),
      });
    }
    return node;
  });
  try {
    const font = getComputedStyle(field).font;
    expect(lineMeasure(field)('abcd')).toBe(font ? 28 : 4 * 16 * 0.6);
  } finally {
    document.createElement = create;
    field.remove();
  }
});
