import { expect, spyOn, test } from 'bun:test';
import { operationTraceId } from '@ovh/core/contracts';
import {
  conversationIdKey,
  DiagnosticContext,
  operationIdKey,
} from '../../packages/tools/src/mcp-diagnostic-context';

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

test('the trace of an operation is computed from its ID, so a restart keeps it', () => {
  const first = new DiagnosticContext().attempt(call).traceId;
  expect(new DiagnosticContext().attempt(call).traceId).toBe(first);
  expect(first).toBe(operationTraceId(call)!);
});

test('an all-zero random value is never used', () => {
  // A fresh Uint8Array is all zeros, so an untouched buffer simulates a zero draw.
  const spy = spyOn(crypto, 'getRandomValues')
    .mockImplementationOnce(<T extends ArrayBufferView | null>(array: T) => array)
    .mockImplementationOnce(<T extends ArrayBufferView | null>(array: T) => array);
  try {
    const unnamed = `call_${'0'.repeat(26)}`;
    expect(new DiagnosticContext().attempt(unnamed).meta.traceparent).not.toMatch(
      /-0{16}-|-0{32}-/,
    );
  } finally {
    spy.mockRestore();
  }
});

test('the conversation ID is added only when the caller knows it', () => {
  const context = new DiagnosticContext();
  const conversation = 'conv_01HZX3QY8K9V6M2N4P5R7S8T9W';
  expect(context.attempt(call).meta).not.toHaveProperty([conversationIdKey]);
  const attempt = context.attempt(call, conversation);
  expect(attempt.meta[conversationIdKey]).toBe(conversation);
  expect(attempt.meta[operationIdKey]).toBe(call);
  expect(Object.keys(attempt.meta).sort()).toEqual(
    ['traceparent', operationIdKey, conversationIdKey].sort(),
  );
});
