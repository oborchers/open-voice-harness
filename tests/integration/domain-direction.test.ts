import { expect, test } from 'bun:test';
import { rejectsRule } from '../../scripts/run';
import { domainDirectionFixtures } from '../../scripts/domain-direction-fixtures';

test('domain ranks, mixed ownership, entry boundaries and schema history stay enforced', () => {
  expect(domainDirectionFixtures()).toBe(19);
});

test('dependency fixture rejection requires an exact rule name', () => {
  const command = [
    'bun',
    '--bun',
    'node_modules/.bin/depcruise',
    'tests/fixtures/domain-direction/packages/core/src/low/up-type.ts',
    '--config',
    'tests/fixtures/domain-direction/config.cjs',
  ];
  expect(() => rejectsRule(command, 'domain-direction-low')).not.toThrow();
  expect(() => rejectsRule(command, 'domain-direction-lo')).toThrow(
    'exact rule domain-direction-lo',
  );
});
