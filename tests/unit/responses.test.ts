import { expect, test } from 'bun:test';
import { Responses } from '../../packages/live/src/responses';
import { externalEnvelope } from '@ovh/core';
import { virtualTime } from './time';
import { harness } from './helpers';

test('immediate Responses work remains busy through local results and continuation, independent agents do not hold it open', () => {
  const { store } = harness();
  const session = store.resume('/test');
  const sent: object[] = [];
  const responses = new Responses(
    'fixture',
    () => {},
    (event) => {
      sent.push(event);
      return true;
    },
  );
  expect(responses.pending).toBe(false);
  responses.event({ type: 'response.created', response: { id: 'r' } }, 'd');
  expect(responses.pending).toBe(true);
  responses.event(
    {
      type: 'response.output_item.done',
      response_id: 'r',
      item: { type: 'function_call', call_id: 'c', name: 'agent_submit', arguments: '{}' },
    },
    'd',
  );
  responses.event({ type: 'response.completed', response: { id: 'r' } }, 'd');
  expect(responses.pending).toBe(true);
  // The open call is journaled. The backend itself waits for its result.
  expect(responses.working).toBe(false);
  responses.result(
    'fixture:response:c',
    externalEnvelope(store, session.id, {
      id: 'result',
      source: 'test',
      kind: 'result',
      text: 'accepted',
      time: '2026-12-11T00:00:00Z',
    }),
  );
  expect(responses.pending).toBe(true);
  expect(sent.at(-1)).toEqual({ type: 'response.create' });
  expect(responses.working).toBe(true);
  responses.event({ type: 'response.created', response: { id: 'r2' } }, 'd');
  responses.event({ type: 'response.completed', response: { id: 'r2' } }, 'd');
  expect(responses.pending).toBe(false);
  for (const type of ['response.failed', 'response.cancelled', 'response.incomplete']) {
    responses.event({ type: 'response.created', response: { id: type } }, 'd');
    responses.event({ type, response: { id: type } }, 'd');
    expect(responses.pending).toBe(false);
  }
  store.close();
});

test('continuation acceptance has a configurable timeout and every pending timer is cancelled', () => {
  const time = virtualTime();
  const { store } = harness();
  const session = store.resume('/test');
  let expired = 0;
  const responses = new Responses(
    'fixture',
    () => {},
    () => true,
    {
      scheduler: time.scheduler,
      timeoutMs: 2000,
      expired: () => {
        expired++;
      },
    },
  );
  const result = externalEnvelope(store, session.id, {
    id: 'result',
    source: 'test',
    kind: 'result',
    text: 'accepted',
    time: time.clock.now(),
  });
  const request = (id: string) => {
    responses.event({ type: 'response.created', response: { id } }, 'd');
    responses.event(
      {
        type: 'response.output_item.done',
        response_id: id,
        item: { type: 'function_call', call_id: id, name: 'test', arguments: '{}' },
      },
      'd',
    );
    responses.event({ type: 'response.completed', response: { id } }, 'd');
    responses.result(`fixture:response:${id}`, result);
  };
  request('first');
  time.advance(1999);
  expect(responses.pending).toBe(true);
  time.advance(1);
  expect(responses.pending).toBe(false);
  expect(expired).toBe(1);
  request('second');
  responses.event({ type: 'response.created', response: { id: 'accepted' } }, 'd');
  expect(time.pending).toBe(0);
  responses.event({ type: 'response.completed', response: { id: 'accepted' } }, 'd');
  request('third');
  expect(time.pending).toBe(1);
  responses.close();
  expect(time.pending).toBe(0);
  expect(responses.pending).toBe(false);
  store.close();
});

test('overlapping continuations replace the first deadline and expire only the latest continuation once', () => {
  const time = virtualTime();
  const { store } = harness();
  const sessionId = store.resume('/test').id;
  let expired = 0;
  const responses = new Responses(
    'fixture',
    () => {},
    () => true,
    {
      scheduler: time.scheduler,
      timeoutMs: 2000,
      expired: () => {
        expired++;
      },
    },
  );
  const result = externalEnvelope(store, sessionId, {
    id: 'result',
    source: 'test',
    kind: 'result',
    text: 'accepted',
    time: time.clock.now(),
  });
  // Both provider responses start before either asks for a continuation.
  for (const id of ['first', 'second']) {
    responses.event({ type: 'response.created', response: { id } }, id);
    responses.event(
      {
        type: 'response.output_item.done',
        response_id: id,
        item: { type: 'function_call', call_id: id, name: 'test', arguments: '{}' },
      },
      id,
    );
  }
  responses.event({ type: 'response.completed', response: { id: 'first' } }, 'first');
  responses.result('fixture:response:first', result);
  expect(time.pending).toBe(1);
  time.advance(500);
  responses.event({ type: 'response.completed', response: { id: 'second' } }, 'second');
  responses.result('fixture:response:second', result);
  expect(time.pending).toBe(1);
  time.advance(1500);
  expect(expired).toBe(0);
  expect(responses.pending).toBe(true);
  time.advance(500);
  expect(expired).toBe(1);
  expect(responses.pending).toBe(false);
  time.advance(2000);
  expect(expired).toBe(1);
  responses.close();
  store.close();
});

test('hosted calls remain pending without response.created and clear on item completion, response failure or close', () => {
  for (const type of ['web_search_call', 'file_search_call', 'code_interpreter_call']) {
    const responses = new Responses(
      'fixture',
      () => {},
      () => true,
    );
    const item = { id: 'hosted', type };
    responses.event({ type: 'response.output_item.added', response_id: 'r', item }, 'd');
    expect(responses.pending).toBe(true);
    responses.event({ type: 'response.output_item.done', response_id: 'r', item }, 'd');
    expect(responses.pending).toBe(false);
    responses.event({ type: 'response.output_item.added', response_id: 'r', item }, 'd');
    responses.event({ type: 'response.failed', response: { id: 'r' } }, 'd');
    expect(responses.pending).toBe(false);
    responses.event({ type: 'response.output_item.added', response_id: 'r', item }, 'd');
    responses.close();
    expect(responses.pending).toBe(false);
  }
});
