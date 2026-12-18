import { expect, test } from 'bun:test';
import { corePortFixtures } from '../../scripts/check-core-ports';

test('core port declarations are checked even when ordinary library checking is skipped', () => {
  expect(corePortFixtures()).toBe(1);
});
