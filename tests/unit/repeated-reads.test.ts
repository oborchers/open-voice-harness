import { expect, test } from 'bun:test';
import { externalEnvelope } from '@ovh/core';
import type { LiveAdapter } from '@ovh/core/contracts';
import { RepeatedReads } from '../../packages/server/src/bootstrap/repeated-reads';
import { harness } from './helpers';

function fixture(keepsToolResults = true) {
  const { store } = harness();
  const session = store.resume('/test');
  let sequence = 0;
  const envelope = (id: string, text: string, source: string) =>
    externalEnvelope(store, session.id, {
      id: `${id}:${++sequence}`,
      source,
      kind: 'tool_result',
      time: '2026-12-22T00:00:00.000Z',
      text,
    });
  const reads = new RepeatedReads({
    live: { keepsToolResults } as LiveAdapter,
    reads: (name) => name === 'status',
    envelope,
  });
  const read = (
    result: unknown,
    options: { name?: string; generation?: number; id?: string } = {},
  ) => {
    const { name = 'status', generation = 1, id = null } = options;
    const sent = reads.shorten(
      { providerGen: generation, callId: `call-${++sequence}`, name },
      { id },
      envelope('result', JSON.stringify({ status: 'succeeded', result }), `tool:${name}`),
    );
    return (JSON.parse(sent.text) as { result: unknown }).result;
  };
  return { read, store };
}

const state = 'open '.repeat(200);

test('an identical repeated read adds only a note that keeps the saved result reachable', () => {
  const { read, store } = fixture();
  const paged = { resultId: 'saved', output: state };
  expect(read(paged)).toEqual(paged);
  expect(read(paged)).toMatchObject({ unchanged: true, resultId: 'saved' });
  expect(read(state, { id: 'other' })).toBe(state);
  expect(read(state, { id: 'other' })).toMatchObject({ unchanged: true });
  // A changed state arrives whole, and so does the next new provider session.
  expect(read(state + 'closed', { id: 'other' })).toBe(state + 'closed');
  expect(read(state + 'closed', { id: 'other', generation: 2 })).toBe(state + 'closed');
  store.close();
});

test('a repeated failure or uncertain outcome still arrives whole', () => {
  const { read, store } = fixture();
  for (const result of [
    { isError: true, output: state },
    { status: 'input_required', output: state },
    { status: 'unknown', output: state },
  ]) {
    expect(read(result, { id: result.status ?? 'error' })).toEqual(result);
    expect(read(result, { id: result.status ?? 'error' })).toEqual(result);
  }
  store.close();
});

test('effects, short results and backends without a kept history are never shortened', () => {
  const { read, store } = fixture();
  expect(read(state, { name: 'mail_send' })).toBe(state);
  expect(read(state, { name: 'mail_send' })).toBe(state);
  expect(read('done')).toBe('done');
  expect(read('done')).toBe('done');
  store.close();
  const client = fixture(false);
  client.read(state);
  expect(client.read(state)).toBe(state);
  client.store.close();
});
