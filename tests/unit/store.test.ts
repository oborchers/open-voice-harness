import { describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import { CursorExpired, Store } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { RuntimeFailure } from '@ovh/core/contracts';
import { database, digest, harness, clock } from './helpers';
import { virtualTime } from './time';

test('runtime failures log once and keep a count per category, location, class, session and minute', () => {
  const time = virtualTime();
  const db = database();
  const log: RuntimeFailure[] = [];
  let next = 0;
  const store = new Store(
    db,
    time.clock,
    { next: (prefix) => `${prefix}_${(++next).toString().padStart(26, '0')}` },
    { digest, logFailure: (failure) => log.push(failure) },
  );
  try {
    const first = store.resume('/first').id;
    const second = store.resume('/second').id;
    const schema = {
      category: 'internal',
      errorClass: 'schema',
      location: 'tool.execution',
    } as const;
    const distinct: RuntimeFailure[] = [
      { ...schema, category: 'provider' },
      { ...schema, errorClass: 'database' },
      { ...schema, location: 'tool.journal' },
    ];
    store.runtimeFailure(first, schema);
    const watermark = store.watermark();
    time.advance(59_000);
    store.runtimeFailure(first, schema);
    expect(store.watermark()).toBe(watermark);
    for (const failure of distinct) store.runtimeFailure(first, failure);
    store.runtimeFailure(second, schema);
    time.advance(1000);
    store.runtimeFailure(first, schema);
    expect(log).toEqual([schema, ...distinct, schema, schema]);
    const entries = (session: typeof first) =>
      store
        .events(0, undefined, session)
        .filter(({ type }) => type === 'runtime.failure')
        .map(({ data }) => data);
    expect(entries(first)).toEqual([
      { ...schema, count: 2 },
      ...distinct.map((failure) => ({ ...failure, count: 1 })),
      { ...schema, count: 1 },
    ]);
    expect(entries(second)).toEqual([{ ...schema, count: 1 }]);

    db.exec(
      "CREATE TRIGGER fail_runtime_event BEFORE INSERT ON events BEGIN SELECT RAISE(FAIL,'disk failure'); END",
    );
    store.runtimeFailure(second, schema);
    store.runtimeFailure(second, schema);
    expect(log.slice(6)).toEqual([
      schema,
      { category: 'internal', location: 'runtime.record_failure', errorClass: 'database' },
    ]);
  } finally {
    store.close();
  }
});

describe('durable state and replay', () => {
  test('retry is one effect, mismatched key conflicts, failed transactions roll back', () => {
    const { store } = harness();
    const session = store.resume('/project');
    const change = () =>
      store.mutate('local:attach', 'key', 'client', () => store.connect(session.id, 'client'));
    expect(change()).toEqual(change());
    expect(store.snapshot(session.id).session.clientGen).toBe(1);
    expect(store.events(0).map((e) => e.seq)).toEqual([1, 2]);
    expect(() => store.mutate('local:attach', 'key', 'provider', () => null)).toThrow(
      'different request',
    );
    expect(() => store.mutate('local:attach', '', '', () => null)).toThrow('required');
    expect(() =>
      store.mutate('failed', 'key', '', () => {
        store.connect(session.id, 'provider');
        throw new Error('crash');
      }),
    ).toThrow('crash');
    expect(store.snapshot(session.id).session.providerGen).toBe(0);
    expect(store.watermark()).toBe(2);
    store.close();
  });
  test('state and event rollback together even when event insert fails', () => {
    const { store, db } = harness();
    const session = store.resume('/project');
    db.exec(
      "CREATE TRIGGER fail_event BEFORE INSERT ON events BEGIN SELECT RAISE(FAIL,'disk failure'); END",
    );
    expect(() => store.connect(session.id, 'client')).toThrow('disk failure');
    expect(store.snapshot(session.id).session.clientGen).toBe(0);
    expect(store.watermark()).toBe(1);
    store.close();
  });
  test('snapshot versions follow the latest inbox change of the folder and the latest transcript change', () => {
    const { store } = harness();
    const session = store.resume('/project');
    const other = store.resume('/elsewhere');
    expect(store.snapshot(session.id)).toMatchObject({ inboxVersion: 0, historyVersion: 0 });
    store.recordEvent(session.id, 'inbox.changed', {});
    const inbox = store.watermark();
    store.recordEvent(other.id, 'inbox.changed', {});
    store.transcript(session.id, {
      role: 'user',
      text: 'hello',
      origin: 'voice',
      hearing: 'received',
    });
    const history = store.watermark();
    const snapshot = store.snapshot(session.id);
    expect(snapshot.inboxVersion).toBe(inbox);
    expect(snapshot.historyVersion).toBeGreaterThanOrEqual(inbox + 1);
    expect(snapshot.historyVersion).toBeLessThanOrEqual(history);
    expect(store.snapshot(other.id).historyVersion).toBe(0);
    expect(store.snapshot(other.id).inboxVersion).toBe(inbox + 1);
    store.close();
  });
  test('snapshot watermark and subscription expose only committed events', () => {
    const { store } = harness();
    const session = store.resume('/project');
    const received: number[] = [];
    const off = store.subscribe((event) => received.push(event.seq));
    store.subscribe(() => {
      throw new Error('consumer disconnected');
    });
    const watermark = store.snapshot(session.id).watermark;
    store.mutate('x', 'one', '', () => {
      store.connect(session.id, 'client');
      store.connect(session.id, 'provider');
      return true;
    });
    expect(received).toEqual([watermark + 1, watermark + 2]);
    off();
    store.connect(session.id, 'backend');
    expect(received).toHaveLength(2);
    expect(store.accepts(session.id, { clientGen: 1, providerGen: 1, backendGen: 1 })).toBe(true);
    store.connect(session.id, 'playback');
    expect(store.accepts(session.id, { playbackEpoch: 0 })).toBe(false);
    store.connect(session.id, 'client');
    expect(store.accepts(session.id, { clientGen: 1 })).toBe(false);
    store.close();
  });
  test('reentrant state changes preserve sequence order for every listener', () => {
    const { store } = harness();
    const session = store.resume('/project');
    const seen: number[] = [];
    store.subscribe((event) => {
      if (event.type === 'connection.client') store.connect(session.id, 'provider');
    });
    store.subscribe((event) => seen.push(event.seq));
    store.mutate('scope', 'key', '', () => {
      store.connect(session.id, 'client');
      store.connect(session.id, 'backend');
      return null;
    });
    expect(seen).toEqual([2, 3, 4]);
    store.close();
  });
  test('snapshot includes pending records and excludes terminal records', () => {
    const { store } = harness();
    const session = store.resume('/project');
    const task = {
      id: parseId('task', 'task_' + '0'.repeat(26)),
      sessionId: session.id,
      conversationId: session.conversationId,
      state: 'running',
      data: { agent: 'worker', title: 'Run checks' },
    } as const;
    store.putRecord(task);
    store.putRecord({
      id: parseId('req', 'req_' + '0'.repeat(26)),
      sessionId: session.id,
      state: 'open',
      kind: 'input',
      data: {},
    });
    store.putRecord({
      id: parseId('msg', 'msg_' + '0'.repeat(26)),
      sessionId: session.id,
      state: 'queued',
      data: 'hello',
    });
    const snapshot = store.snapshot(session.id);
    expect(snapshot.tasks).toEqual([task]);
    expect(snapshot.requests).toHaveLength(1);
    expect(snapshot.messages).toHaveLength(1);
    expect(store.events(snapshot.watermark)).toEqual([]);
    store.putRecord({
      ...task,
      state: 'completed',
      data: { ...task.data, finishedAt: clock.now() },
    });
    expect(store.snapshot(session.id).tasks).toEqual([]);
    const other = store.resume('/other');
    expect(() =>
      store.putRecord({ ...task, sessionId: other.id, conversationId: other.conversationId }),
    ).toThrow('another session');
    expect(() => store.snapshot(parseId('ses', 'ses_' + 'Z'.repeat(26)))).toThrow('not found');
    store.close();
  });
  test('initializing again keeps the stored selection, retry results, retention floor and sequence', () => {
    let now = clock.now();
    const time = { now: () => now };
    const { store, db } = harness(database(), time);
    const session = store.resume('/project');
    const result = store.mutate('local:attach', 'key', 'client', () =>
      store.connect(session.id, 'client'),
    );
    now = '2027-01-11T12:00:00.000Z';
    store.prune();
    const reopened = harness(db, time).store;
    expect(reopened.resume('/project')).toEqual(result);
    expect(
      reopened.mutate<typeof result>('local:attach', 'key', 'client', () => {
        throw new Error('Already committed');
      }),
    ).toEqual(result);
    expect(() => reopened.events(0)).toThrow(CursorExpired);
    expect(reopened.events(2)).toEqual([]);
    expect(reopened.watermark()).toBe(2);
    expect(() => reopened.events(-1)).toThrow('cursor');
    expect(() => reopened.events(3)).toThrow('cursor');
    reopened.connect(session.id, 'provider');
    expect(reopened.events(2).map((e) => e.seq)).toEqual([3]);
    reopened.close();
  });
  test('arbitrary retries and disconnect cursors never lose or duplicate committed effects', () => {
    fc.assert(
      fc.property(fc.array(fc.nat(20), { maxLength: 60 }), (keys) => {
        const { store } = harness();
        const session = store.resume('/project');
        for (const key of keys)
          store.mutate('client', String(key), '', () => store.connect(session.id, 'client'));
        expect(store.snapshot(session.id).session.clientGen).toBe(new Set(keys).size);
        const all = store.events(0);
        for (const event of all)
          expect(store.events(event.seq)).toEqual(all.filter((e) => e.seq > event.seq));
        store.close();
      }),
      { numRuns: 50, seed: 20261210 },
    );
  });
  test('resumes the stored selection and creates a new session when it is absent', () => {
    const { store, db } = harness();
    const first = store.resume('/a');
    expect(store.resume('/a')).toEqual(first);
    const second = store.resume('/a', true);
    expect(second.id).not.toBe(first.id);
    expect(store.resume('/a')).toEqual(second);
    expect(store.resume('/b').id).not.toBe(second.id);
    db.query('DELETE FROM selected_conversations WHERE folder=?').run('/a');
    const third = store.resume('/a');
    expect(third.id).not.toBe(second.id);
    expect(store.resume('/a')).toEqual(third);
    expect(store.conversations.list('/a', 10).conversations).toHaveLength(3);
    store.close();
  });
});
