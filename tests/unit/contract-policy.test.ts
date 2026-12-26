import { expect, test } from 'bun:test';
import { oasdiffExceptions } from '../../scripts/contract-policy';

test('an oasdiff exception applies until the baseline holds it', () => {
  const merged = 'DR-9998 GET /v1/old API path removed without deprecation';
  const added = 'DR-9999 GET /v1/test API path removed without deprecation';
  const source = `# comment\n${merged}\n${added}\n`;
  expect(oasdiffExceptions(source, `${merged}\n`)).toBe(
    'GET /v1/test API path removed without deprecation\n',
  );
  expect(oasdiffExceptions(source, source)).toBe('');
});
