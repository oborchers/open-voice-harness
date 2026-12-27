import { expect, test } from 'bun:test';
import { appendTokenizer } from '../../packages/live/src/append-tokens';

test('counts only after its vocabulary is loaded', () => {
  const tokens = appendTokenizer();
  expect(() => tokens.count('cold')).toThrow('has not been preloaded');
  tokens.preload();
  expect(tokens.count('one two three')).toBe(3);
  expect(tokens.within('one two three', 3)).toBe(true);
  expect(tokens.within('one two three', 2)).toBe(false);
});
