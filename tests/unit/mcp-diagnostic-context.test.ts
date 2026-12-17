import { expect, test } from 'bun:test';
import { DiagnosticContext, operationIdKey } from '../../packages/tools/src/mcp-diagnostic-context';

const call = 'call_01HZX3QY8K9V6M2N4P5R7S8T9W';

test('one trace per operation, a new span for every attempt', () => {
  const context = new DiagnosticContext();
  const first = context.attempt(call);
  const second = context.attempt(call);
  expect(first.meta.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-00$/);
  expect(first.meta[operationIdKey]).toBe(call);
  expect(second.traceId).toBe(first.traceId);
  expect(second.spanId).not.toBe(first.spanId);
  expect(context.attempt('call_01HZX3QY8K9V6M2N4P5R7S8T9X').traceId).not.toBe(first.traceId);
});

test('the trace table stays bounded and a forgotten operation starts a new trace', () => {
  const context = new DiagnosticContext();
  const first = context.attempt(call).traceId;
  for (let index = 0; index < 300; index++) context.attempt(`call_${index}`);
  expect(context.attempt(call).traceId).not.toBe(first);
});

test('an all-zero random value is never used', () => {
  const original = crypto.getRandomValues.bind(crypto);
  let zeros = 2;
  crypto.getRandomValues = ((array: Uint8Array) => {
    if (zeros-- > 0) return array.fill(0);
    return original(array);
  }) as typeof crypto.getRandomValues;
  try {
    expect(new DiagnosticContext().attempt(call).meta.traceparent).not.toMatch(/-0{16}-|-0{32}-/);
  } finally {
    crypto.getRandomValues = original;
  }
});
