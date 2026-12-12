import { describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import { migrate, migrations, CursorExpired } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import { database, harness, clock } from './helpers';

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
      state: 'running',
      data: null,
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
    store.putRecord({ ...task, state: 'completed' });
    expect(store.snapshot(session.id).tasks).toEqual([]);
    const other = store.resume('/other');
    expect(() => store.putRecord({ ...task, sessionId: other.id })).toThrow('another session');
    expect(() => store.snapshot(parseId('ses', 'ses_' + 'Z'.repeat(26)))).toThrow('not found');
    store.close();
  });
  test('migrates the previous schema without losing records and refuses future versions', () => {
    const db = database();
    db.exec(migrations[0]);
    db.exec('PRAGMA user_version=1');
    db.query('INSERT INTO sessions VALUES(?,?,?)').run('legacy', '/project', '{"legacy":true}');
    db.query('INSERT INTO records VALUES(?,?,?)').run('legacy-record', 'legacy', '{"legacy":true}');
    migrate(db);
    expect(db.query('SELECT value FROM records WHERE id=?').get('legacy-record')).toEqual({
      value: '{"legacy":true}',
    });
    expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: migrations.length });
    migrate(db);
    db.exec('PRAGMA user_version=99');
    expect(() => migrate(db)).toThrow('newer');
    db.close();
  });
  test('retention rejects stale cursors but preserves the watermark after deleting all rows', () => {
    let now = clock.now();
    const { store } = harness(database(), { now: () => now });
    const session = store.resume('/project');
    now = '2027-01-11T12:00:00.000Z';
    store.prune();
    expect(() => store.events(0)).toThrow(CursorExpired);
    expect(store.events(1)).toEqual([]);
    expect(store.watermark()).toBe(1);
    expect(() => store.events(-1)).toThrow('cursor');
    expect(() => store.events(2)).toThrow('cursor');
    store.connect(session.id, 'client');
    expect(store.events(1).map((e) => e.seq)).toEqual([2]);
    store.close();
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
  test('resumes the last session in a folder and supports an explicit new session', () => {
    const { store } = harness();
    const first = store.resume('/a');
    expect(store.resume('/a')).toEqual(first);
    const second = store.resume('/a', true);
    expect(second.id).not.toBe(first.id);
    expect(store.resume('/a')).toEqual(second);
    expect(store.resume('/b').id).not.toBe(second.id);
    store.close();
  });
});
