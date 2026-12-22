import { expect, test } from 'bun:test';
import { externalEnvelope } from '@ovh/core';
import { rateLimitWait } from '../../packages/live/src/gpt-rate-limit';
import { Responses } from '../../packages/live/src/responses';
import { harness } from './helpers';
import { virtualTime } from './time';

const limited = (message: string, id = 'r2') => ({
  type: 'response.failed',
  response: { id, error: { code: 'rate_limit_exceeded', message } },
});
const message = 'Rate limit reached on tokens per min. Please try again in 6.5s.';

test('the named wait is read, bounded and only for rate limits', () => {
  const wait = (text: string) => rateLimitWait({ error: { message: text } });
  expect(wait('Rate limit reached. Please try again in 350ms.')).toBe(350);
  expect(wait('Rate limit reached. Please try again in 6.5s.')).toBe(6500);
  expect(wait('Rate limit reached. Please try again in 45s.')).toBe(45_000);
  expect(wait('Rate limit reached. Please try again in 6m0s.')).toBe(60_000);
  expect(wait('Rate limit reached.')).toBe(5000);
  expect(rateLimitWait({ error: { code: 'server_error', message: 'broken' } })).toBeUndefined();
  expect(rateLimitWait({})).toBeUndefined();
});

/** A backend that has run one tool and was asked to continue. */
function continuing(timeoutMs = 0) {
  const time = virtualTime();
  const { store } = harness();
  const session = store.resume('/test');
  const sent: { type: string; event_id?: string }[] = [];
  const events: string[] = [];
  let connected = true;
  const responses = new Responses(
    'fixture',
    (event) => events.push(event.type),
    (event) => {
      sent.push(event as { type: string });
      return connected;
    },
    { scheduler: time.scheduler, timeoutMs, expired: () => events.push('expired') },
  );
  responses.event({ type: 'response.created', response: { id: 'r1' } }, 'd');
  responses.event(
    {
      type: 'response.output_item.done',
      response_id: 'r1',
      item: { type: 'function_call', call_id: 'c', name: 'mail_send', arguments: '{}' },
    },
    'd',
  );
  responses.event({ type: 'response.completed', response: { id: 'r1' } }, 'd');
  responses.result(
    'fixture:response:c',
    externalEnvelope(store, session.id, {
      id: 'result',
      source: 'test',
      kind: 'result',
      text: 'sent',
      time: time.clock.now(),
    }),
  );
  responses.event({ type: 'response.created', response: { id: 'r2' } }, 'd');
  const count = (type: string) => sent.filter((event) => event.type === type).length;
  return {
    responses,
    time,
    events,
    sent,
    count,
    disconnect: () => (connected = false),
    close: () => {
      responses.close();
      store.close();
    },
  };
}

test('a rate limit is retried after the named wait without repeating any tool', () => {
  const { responses, time, events, count, close } = continuing();
  responses.event(limited(message), 'd');
  expect(responses.working).toBe(true);
  time.advance(6499);
  expect(count('response.create')).toBe(1);
  time.advance(1);
  expect(count('response.create')).toBe(2);
  expect(count('response.item.create')).toBe(1);
  expect(events).toEqual(['toolRequested']);
  responses.event({ type: 'response.created', response: { id: 'r3' } }, 'd');
  responses.event({ type: 'response.completed', response: { id: 'r3' } }, 'd');
  expect(responses.pending).toBe(false);
  close();
});

/** The provider refuses the running response, then OVH waits and asks again. */
function refuse(call: ReturnType<typeof continuing>, id: string, delegationId = 'd'): void {
  call.responses.event({ type: 'response.created', response: { id } }, delegationId);
  call.responses.event(limited(message, id), delegationId);
  expect(call.responses.working).toBe(true);
  call.time.advance(6500);
}

test('a delegation is retried four times, then reported as failed', () => {
  const call = continuing();
  const { responses, time, events, count } = call;
  for (const id of ['r2', 'r3', 'r4', 'r5']) refuse(call, id);
  expect(count('response.create')).toBe(5);
  expect(events).toEqual(['toolRequested']);
  responses.event({ type: 'response.created', response: { id: 'r6' } }, 'd');
  responses.event(limited(message, 'r6'), 'd');
  expect(events).toEqual(['toolRequested', 'delegationFailed']);
  time.advance(600_000);
  expect(count('response.create')).toBe(5);
  expect(responses.pending).toBe(false);
  // A later request of the same delegation starts with all its retries again.
  refuse(call, 'r7');
  expect(count('response.create')).toBe(6);
  call.close();
});

test('another failure after a retry is reported at once, a completed or cancelled one resets', () => {
  const call = continuing();
  const { responses, time, events, count } = call;
  refuse(call, 'r2');
  responses.event({ type: 'response.created', response: { id: 'r3' } }, 'd');
  responses.event({ type: 'response.failed', response: { id: 'r3' } }, 'd');
  expect(events).toEqual(['toolRequested', 'delegationFailed']);
  responses.event({ type: 'response.created', response: { id: 'r4' } }, 'd');
  responses.event(limited(message, 'r4'), 'd');
  responses.event({ type: 'response.cancelled', response: { id: 'r4' } }, 'd');
  expect(responses.pending).toBe(false);
  time.advance(600_000);
  expect(count('response.create')).toBe(2);
  call.close();
});

test('a rejected or unsendable retry ends cleanly', () => {
  const rejected = continuing(30_000);
  rejected.responses.event(limited(message), 'd');
  rejected.time.advance(6500);
  rejected.responses.rejected(rejected.sent.at(-1)!.event_id!);
  expect(rejected.events).toEqual(['toolRequested', 'delegationFailed']);
  expect(rejected.responses.pending).toBe(false);
  rejected.time.advance(60_000);
  expect(rejected.events).toEqual(['toolRequested', 'delegationFailed']);
  rejected.close();
  const offline = continuing();
  offline.responses.event(limited(message), 'd');
  offline.disconnect();
  offline.time.advance(6500);
  expect(offline.events).toEqual(['toolRequested', 'delegationFailed']);
  expect(offline.responses.pending).toBe(false);
  offline.close();
});

test('a late refusal of a settled retry reports nothing', () => {
  const call = continuing();
  const { responses, events, sent } = call;
  refuse(call, 'r2');
  const retried = sent.at(-1)!.event_id!;
  responses.event({ type: 'response.created', response: { id: 'r3' } }, 'd');
  responses.event({ type: 'response.completed', response: { id: 'r3' } }, 'd');
  responses.rejected(retried);
  expect(events).toEqual(['toolRequested']);
  call.close();
});

test('two delegations are retried independently', () => {
  const { responses, time, events, count, close } = continuing();
  responses.event({ type: 'response.created', response: { id: 'other' } }, 'e');
  responses.event(limited(message), 'd');
  responses.event(limited(message, 'other'), 'e');
  time.advance(6500);
  expect(count('response.create')).toBe(3);
  responses.event({ type: 'response.created', response: { id: 'r3' } }, 'd');
  responses.event({ type: 'response.completed', response: { id: 'r3' } }, 'd');
  responses.event({ type: 'response.created', response: { id: 'other2' } }, 'e');
  responses.event(limited(message, 'other2'), 'e');
  time.advance(6500);
  expect(count('response.create')).toBe(4);
  expect(events).toEqual(['toolRequested']);
  close();
});

test('closing or a provider continuation cancels the waiting retry', () => {
  const resumed = continuing();
  resumed.responses.event(limited(message), 'd');
  resumed.responses.event({ type: 'response.created', response: { id: 'r3' } }, 'd');
  resumed.time.advance(60_000);
  expect(resumed.count('response.create')).toBe(1);
  resumed.close();
  const closed = continuing();
  closed.responses.event(limited(message), 'd');
  closed.responses.stopRetries();
  closed.time.advance(60_000);
  expect(closed.count('response.create')).toBe(1);
  expect(closed.responses.pending).toBe(false);
  closed.close();
});
