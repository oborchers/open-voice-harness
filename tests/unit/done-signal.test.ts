import { expect, test } from 'bun:test';
import type { SessionId } from '@ovh/core/contracts';
import type { Store } from '@ovh/core';
import {
  delegationHangMs,
  doneQuietMs,
  WorkSignal,
} from '../../packages/server/src/ingress/work-signal';
import { virtualTime } from './time';

const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

/** `delegated` is undefined for a model without delegation. */
function fixture(delegated: boolean | undefined) {
  const time = virtualTime();
  const state = { delegated, running: false, queued: false, attached: true, unsent: false };
  const sent: string[] = [];
  const confirmed: string[] = [];
  const work = new WorkSignal({
    store: {
      subscribe: () => () => {},
      voice: {
        now: () => time.scheduler.now(),
        callId: () => 'call',
        calls: { startedAt: () => undefined },
      },
      toolCallQueries: {
        hasRunningVoiceCalls: () => state.running,
        hasQueuedVoiceCalls: () => state.queued,
        awaitsAnswerSince: () => false,
      },
      tasks: { list: () => [] },
    } as unknown as Store,
    sessionId: 'session' as SessionId,
    live: {
      get delegatedWork() {
        return state.delegated;
      },
      get immediateWork() {
        return state.unsent;
      },
      confirmHandoff: () => confirmed.push('confirmed'),
    } as never,
    scheduler: time.scheduler,
    attached: () => state.attached,
    send: (data) => {
      const { type } = JSON.parse(data) as { type: string };
      if (type === 'done') sent.push(type);
    },
  });
  const step = async (change: Partial<typeof state>) => {
    Object.assign(state, change);
    work.changed();
    await settle();
  };
  const outcome = async (confirmed: boolean) => {
    work.outcome(confirmed);
    await settle();
  };
  return { time, work, step, outcome, sent, confirmed };
}

test('three calls one after another sound once, after the delegation has finished', async () => {
  const f = fixture(true);
  for (let call = 0; call < 3; call++) {
    await f.step({ running: true, delegated: false });
    await f.outcome(true);
    await f.step({ running: false, delegated: true });
    f.time.advance(5000);
  }
  expect(f.sent).toEqual([]);
  await f.step({ delegated: false });
  expect(f.sent).toEqual(['done']);
  expect(f.confirmed).toHaveLength(1);
});

test('a result the model has not been given yet holds the sound', async () => {
  const f = fixture(false);
  await f.step({ unsent: true });
  await f.outcome(true);
  expect(f.sent).toEqual([]);
  await f.step({ unsent: false });
  expect(f.sent).toEqual(['done']);
});

test('a call of a batch that waits for its turn holds the sound', async () => {
  const f = fixture(false);
  await f.step({ queued: true });
  await f.outcome(true);
  expect(f.sent).toEqual([]);
  await f.step({ queued: false });
  expect(f.sent).toEqual(['done']);
});

test('a failure anywhere in a request silences it, and the next request sounds again', async () => {
  const f = fixture(true);
  await f.outcome(true);
  await f.outcome(false);
  await f.step({ delegated: false });
  expect(f.sent).toEqual([]);
  await f.step({ delegated: true });
  await f.outcome(false);
  await f.outcome(true);
  await f.step({ delegated: false });
  expect(f.sent).toEqual([]);
  await f.outcome(true);
  expect(f.sent).toEqual(['done']);
});

test('a hung delegation and a lost provider drop the sound', async () => {
  const f = fixture(true);
  await f.outcome(true);
  f.time.advance(delegationHangMs);
  await f.step({ delegated: false });
  expect(f.sent).toEqual([]);
  await f.step({ delegated: true });
  await f.outcome(true);
  f.work.observe({ type: 'closed', providerGen: 1, reason: 'expired' });
  await f.step({ delegated: false });
  expect(f.sent).toEqual([]);
  expect(f.confirmed).toEqual([]);
});

test('a model without delegation sounds after a quiet with no new call', async () => {
  const f = fixture(undefined);
  await f.outcome(true);
  f.time.advance(doneQuietMs - 1);
  await f.step({ running: true });
  f.time.advance(doneQuietMs);
  await f.step({ running: false });
  await f.outcome(true);
  f.time.advance(doneQuietMs - 1);
  expect(f.sent).toEqual([]);
  f.time.advance(1);
  expect(f.sent).toEqual(['done']);
});

test('a hang-up drops a sound that still waits for its quiet', async () => {
  const f = fixture(undefined);
  await f.outcome(true);
  f.work.stop();
  f.time.advance(doneQuietMs);
  expect(f.sent).toEqual([]);
});
