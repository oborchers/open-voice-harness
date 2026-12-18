import { expect, test } from 'bun:test';
import { kernelIndependentFixtures } from '../../scripts/kernel-independent-fixtures';

test('kernel rejects value and type domain imports and allows infrastructure dependencies', () => {
  expect(kernelIndependentFixtures()).toBe(4);
});
