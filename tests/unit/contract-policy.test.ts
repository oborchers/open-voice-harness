import { expect, test } from 'bun:test';
import { assertOperationRemovals, operationDeprecation } from '../../scripts/contract-policy';

test('generation preserves deprecation markers and validates the UTC sunset date', () => {
  const operation = 'GET /v1/test';
  expect(operationDeprecation({}, operation)).toEqual({});
  expect(operationDeprecation({ deprecated: true, 'x-sunset': '2028-02-29' }, operation)).toEqual({
    deprecated: true,
    'x-sunset': '2028-02-29',
  });
  expect(() => operationDeprecation({ deprecated: true }, operation)).toThrow('require x-sunset');
  for (const date of ['2027-02-29', '2028-2-29', '2028-02-29T00:00:00Z']) {
    expect(() => operationDeprecation({ deprecated: true, 'x-sunset': date }, operation)).toThrow(
      'valid UTC date in YYYY-MM-DD format',
    );
  }
});

test('the comparison contract protects an operation until its announced sunset', () => {
  const base = '{"paths":{"/v1/test":{"get":{"deprecated":true,"x-sunset":"2027-01-12"}}}}';
  const empty = '{"paths":{}}';
  const otherMethod = '{"paths":{"/v1/test":{"post":{}}}}';
  expect(() => assertOperationRemovals(base, base, '2027-01-11')).not.toThrow();
  for (const removed of [empty, otherMethod]) {
    expect(() => assertOperationRemovals(base, removed, '2027-01-11')).toThrow(
      'GET /v1/test: operation removed before x-sunset 2027-01-12',
    );
    expect(() => assertOperationRemovals(base, removed, '2027-01-12')).not.toThrow();
  }
});
