import { expect, test } from 'bun:test';
import { domainEntryFixtures } from '../../scripts/domain-entry-fixtures';

test('core domains reject private cross-imports and reject store bypasses and allow entry and local imports', () => {
  expect(domainEntryFixtures()).toBe(5);
});
