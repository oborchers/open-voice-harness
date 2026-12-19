import { expect, test } from 'bun:test';
import { checkTableOwnership, tableOwnershipErrors } from '../../scripts/table-ownership';
import { tableOwnershipFixtures } from '../../scripts/table-ownership-fixtures';

test('table owners reject foreign writes and allow owner, composition, schema and read access', () => {
  expect(tableOwnershipFixtures()).toBe(16);
});
test('every core SQL write and schema table has its declared owner', async () => {
  expect(await checkTableOwnership()).toBeGreaterThan(0);
});
test('physical tables have one owner', () => {
  expect(() =>
    tableOwnershipErrors('one.ts', '', [
      { name: 'one', files: ['one.ts'], folders: [], tables: ['shared'] },
      { name: 'two', files: [], folders: [], tables: ['shared'] },
    ]),
  ).toThrow('duplicate owner for shared');
});
