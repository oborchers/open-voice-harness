import { expect, test } from 'bun:test';
import { sizeRatchetFixtures } from '../../scripts/size-ratchet-fixtures';

test('file growth fixtures exercise working files, Git baselines and both quality modes', async () => {
  expect(await sizeRatchetFixtures()).toBe(18);
});
