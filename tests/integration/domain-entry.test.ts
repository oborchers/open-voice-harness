import { expect, test } from 'bun:test';
import { domainEntryFixtures } from '../../scripts/domain-entry-fixtures';

test('core domains reject private cross-imports and allow entry, store and local imports', () => {
  expect(domainEntryFixtures()).toBe(4);
});
