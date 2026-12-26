import { expect, test } from 'bun:test';
import { internalEnvelope } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import { Responses } from '../../packages/live/src/responses';
import { fixture } from './relay-fixture';

function prepared(recovery = {}) {
  const f = fixture({ recovery: { maxRenewals: 0, ...recovery } });
  f.store.conversation.save(f.state().id, 1, {
    conversation: 'We discussed the migration. Ada is now checking the final proposal.',
    important: 'Please ask Ada for approval. Keep the limit at 42 servers.',
  });
  const c = f.client();
  f.hello(c);
  return {
    ...f,
    c,
    pressure(ratio = 0.85, providerGen = f.state().providerGen) {
      f.emit({
        type: 'usage',
        providerGen,
        reporting: 'cumulative',
        estimate: false,
        contextUsageRatio: ratio,
      });
    },
    bridges: () => f.store.events(0).filter((event) => event.type === 'context.bridge'),
    control(type: 'activity' | 'media_output', value: boolean) {
      f.relay.receive(
        c.link,
        JSON.stringify({
          type,
          clientGen: f.state().clientGen,
          providerGen: f.state().providerGen,
          playbackEpoch: f.state().playbackEpoch,
          ...(type === 'activity'
            ? { speaking: value, probability: 1, time: 0 }
            : { playing: value, time: 0 }),
        }),
      );
    },
  };
}

test('threshold bridges exactly once after a pause with no new connection or budget reset', () => {
  const f = prepared();
  f.pressure(0.849);
  f.time.advance(500);
  expect(f.bridges()).toHaveLength(0);
  f.control('activity', false);
  f.pressure();
  f.time.advance(499);
  expect(f.bridges()).toHaveLength(0);
  f.time.advance(1);
  expect(f.bridges()).toHaveLength(1);
  expect(f.injected.every((part) => part.mode === 'silent')).toBe(true);
  expect(JSON.stringify(f.injected)).toContain('42 servers');
  expect(JSON.stringify(f.injected)).toContain('Ada');
  expect(f.inputs).toHaveLength(1);
  expect(f.state().providerGen).toBe(1);
  expect(f.store.voice.budget(f.state().id, true)).toBe(1000);
  f.pressure(0.3);
  f.pressure(0.99);
  f.time.advance(500);
  expect(f.bridges()).toHaveLength(1);
  expect(f.store.voice.reserveProvider(f.state().id, 1)).toBe(true);
  expect(f.store.voice.reserveIdleProvider(f.state().id, 1)).toBe(true);
  expect(f.c.closes).toBe(0);
  f.done();
});

test('speech, output and requested or running tools defer the pending bridge', () => {
  const f = prepared();
  f.control('activity', true);
  f.pressure();
  f.time.advance(1000);
  expect(f.bridges()).toHaveLength(0);
  f.control('activity', false);
  f.control('media_output', true);
  f.time.advance(1000);
  expect(f.bridges()).toHaveLength(0);
  f.control('media_output', false);
  const call = {
    id: parseId('call', 'call_00000000000000000000000001'),
    sessionId: f.state().id,
    state: 'requested' as const,
    data: {},
  };
  f.store.putRecord(call);
  f.time.advance(1000);
  expect(f.bridges()).toHaveLength(0);
  f.store.putRecord({ ...call, state: 'running' });
  f.time.advance(1000);
  expect(f.bridges()).toHaveLength(0);
  f.store.putRecord({ ...call, state: 'succeeded' });
  f.time.advance(500);
  expect(f.bridges()).toHaveLength(1);
  f.done();
});

test('hosted tools and Responses continuation defer a bridge until the backend finishes', () => {
  const f = prepared();
  const responses = new Responses(
    'fixture',
    () => {},
    () => true,
  );
  Object.defineProperty(f.live, 'immediateWork', { get: () => responses.pending });
  responses.event({ type: 'response.created', response: { id: 'r' } }, 'd');
  responses.event(
    { type: 'response.output_item.added', item: { id: 'search', type: 'web_search_call' } },
    'd',
  );
  f.pressure();
  f.time.advance(1000);
  expect(f.bridges()).toHaveLength(0);
  responses.event(
    { type: 'response.output_item.done', item: { id: 'search', type: 'web_search_call' } },
    'd',
  );
  responses.event(
    {
      type: 'response.output_item.done',
      item: { type: 'function_call', call_id: 'c', name: 'task' },
    },
    'd',
  );
  responses.event({ type: 'response.completed', response: { id: 'r' } }, 'd');
  responses.result(
    'fixture:response:c',
    internalEnvelope({ id: 'tool', time: f.time.clock.now(), text: 'Task accepted' }),
  );
  f.time.advance(1000);
  expect(f.bridges()).toHaveLength(0);
  responses.event({ type: 'response.created', response: { id: 'next' } }, 'd');
  f.time.advance(500);
  expect(f.bridges()).toHaveLength(0);
  responses.event({ type: 'response.completed', response: { id: 'next' } }, 'd');
  f.time.advance(500);
  expect(f.bridges()).toHaveLength(1);
  f.done();
});

test('absent client and standby defer the bridge; missing compaction can become available later', () => {
  const f = prepared({ maxRenewals: 1 });
  f.pressure();
  f.relay.detach(f.c.link);
  f.time.advance(1000);
  expect(f.bridges()).toHaveLength(0);
  const returned = f.client();
  f.hello(returned, { resumeToken: 'resume-1' });
  const { providerGen } = f.state();
  f.emit({ type: 'paused', providerGen, observation: 'observed' });
  f.pressure();
  f.time.advance(1000);
  expect(f.bridges()).toHaveLength(0);
  f.emit({ type: 'resumed', providerGen, observation: 'observed' });
  f.time.advance(500);
  expect(f.bridges()).toHaveLength(1);
  f.done();
  const g = fixture();
  const c = g.client();
  g.hello(c);
  g.emit({
    type: 'usage',
    providerGen: 1,
    reporting: 'cumulative',
    estimate: false,
    contextUsageRatio: 0.9,
  });
  g.time.advance(1000);
  expect(g.injected).toHaveLength(0);
  g.store.conversation.save(g.state().id, 1, {
    conversation: 'Current status',
    important: 'Open request',
  });
  g.time.advance(250);
  expect(g.store.events(0).filter((event) => event.type === 'context.bridge')).toHaveLength(1);
  g.done();
});

test('configured context threshold applies and provider replacement resets one-shot admission', () => {
  const f = prepared({ contextRenewalRatio: 0.9, maxRenewals: 1 });
  for (const ratio of [NaN, Infinity, -1, 1.1, 0.849]) f.pressure(ratio);
  f.time.advance(500);
  expect(f.bridges()).toHaveLength(0);
  f.pressure(0.85);
  f.time.advance(250);
  expect(f.bridges()).toHaveLength(1);
  f.emit({ type: 'transcript', providerGen: 1, role: 'user', text: 'Recent speech' });
  f.emit({ type: 'error', providerGen: 1, code: 'test', message: 'test' });
  f.time.advance(5000);
  expect(f.state().providerGen).toBe(2);
  f.pressure(0.99, 1);
  f.time.advance(500);
  expect(f.bridges()).toHaveLength(1);
  f.pressure(0.85);
  f.time.advance(250);
  expect(f.bridges()).toHaveLength(2);
  f.done();
  const g = prepared({ contextRenewalRatio: 0.7 });
  g.pressure(0.7);
  g.time.advance(500);
  expect(g.bridges()).toHaveLength(1);
  g.done();
});

test('context updates refused for size retry only on more room or changed content', () => {
  const f = prepared({ refreshIntervalSeconds: 1 });
  let stateAttempts = 0;
  let bridgeAttempts = 0;
  f.live.inject = (value) => {
    if (typeof value !== 'string' && value.kind === 'state') stateAttempts++;
    if (typeof value !== 'string' && value.kind === 'internal') bridgeAttempts++;
    return false;
  };
  const addTask = (taskId: string) =>
    f.store.putRecord({
      id: parseId('task', taskId),
      sessionId: f.state().id,
      conversationId: f.state().conversationId,
      state: 'running',
      data: { agent: 'worker', title: 'Current task' },
    });
  addTask('task_' + '1'.repeat(26));
  f.pressure(0.9);
  f.time.advance(3000);
  expect([bridgeAttempts, stateAttempts]).toEqual([1, 1]);
  f.pressure(0.93);
  f.time.advance(2000);
  expect([bridgeAttempts, stateAttempts]).toEqual([1, 1]);
  f.pressure(0.8);
  f.time.advance(2000);
  expect([bridgeAttempts, stateAttempts]).toEqual([2, 2]);
  f.store.conversation.save(f.state().id, 2, { conversation: 'Changed', important: '' });
  addTask('task_' + '2'.repeat(26));
  f.time.advance(2000);
  expect([bridgeAttempts, stateAttempts]).toEqual([3, 3]);
  expect(f.bridges()).toHaveLength(0);
  f.done();
});
