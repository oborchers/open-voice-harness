import { expect, test } from 'bun:test';
import { highAdvisory, readAdvisories } from '../../scripts/supply';

test('audit advisories are read per package, and only high ones block', () => {
  const low = readAdvisories({
    hono: [{ id: 1, severity: 'low', title: 'fixture' }],
    glob: [{ severity: 'moderate' }, { severity: 'low' }],
  });
  expect(low.map((item) => item.severity)).toEqual(['low', 'moderate', 'low']);
  expect(highAdvisory(low)).toBe(false);
  expect(highAdvisory(readAdvisories({ a: [{ severity: 'low' }, { severity: 'critical' }] }))).toBe(
    true,
  );
  expect(readAdvisories({})).toEqual([]);
});

test('an unknown audit answer fails instead of passing', () => {
  for (const input of [null, [], { a: { severity: 'high' } }, { a: [{}] }])
    expect(() => readAdvisories(input)).toThrow();
});
