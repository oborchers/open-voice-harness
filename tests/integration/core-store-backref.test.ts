import { expect, test } from 'bun:test';
import { coreStoreBackrefFixtures } from '../../scripts/core-store-backref-fixtures';

test('core rejects value and type imports of Store except through its public index', () => {
  expect(coreStoreBackrefFixtures()).toBe(3);
});
