import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import { FakeLive } from '@ovh/live';
import { parseId } from '@ovh/core/contracts';
import { VoiceIdle } from '../../packages/server/src/ingress/voice-idle';
import { eventRetention } from '../../packages/server/src/bootstrap/retention';
import { ToolCalls } from '../../packages/core/src/tool-calls';
import { database, harness } from './helpers';
import { virtualTime } from './time';

test('a live idle tick and journal correlation use the same indexed queries after 100,000 historical events and records', () => {
  const time = virtualTime();
  const db = database();
  const queries: string[] = [];
  const { store, ids } = harness(
    {
      ...db,
      query(sql) {
        queries.push(sql);
        return db.query(sql);
      },
    },
    time.clock,
  );
  const { id } = store.create('/test');
  const idle = new VoiceIdle({
    store,
    id,
    live: new FakeLive(),
    profile: effectiveConfig([], false).values.profile,
    scheduler: time.scheduler,
    state: () => ({ started: true, ready: true, active: true, away: false }),
    signal() {},
    closeProvider() {},
    openProvider() {},
    endSession() {},
  });
  const journal = new ToolCalls(store, id, ids);
  const request = {
    scope: 'live:fixture',
    providerGen: 1,
    providerCallId: 'original',
    name: 'lookup',
    input: {},
  };
  const measure = () => {
    queries.length = 0;
    time.advance(250);
    const tick = queries.splice(0);
    expect(journal.prepare(request).fresh).toBe(false);
    return { tick, lookup: queries.splice(0) };
  };
  try {
    journal.prepare(request);
    idle.start();
    time.advance(500);
    const before = measure();
    const range = 'WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<100000)';
    const watermark = store.watermark();
    db.query(
      `${range} INSERT INTO events(seq,session_id,time,value)
      SELECT ?1+i,?2,?3,json_object('schemaVersion',1,'seq',?1+i,'time',?3,'type','fixture.completed',
      'sessionId',?2,'source','runtime','refs',json_array(),'clientGen',0,'providerGen',0,'data',null) FROM n`,
    ).run(watermark, id, time.clock.now());
    db.query(
      `${range} INSERT INTO records(id,session_id,value)
      SELECT printf('call_%026d',100+i),?1,json_object('id',printf('call_%026d',100+i),
      'sessionId',?1,'state','succeeded','data',json_object('scope','live:fixture',
      'providerCallId',printf('finished-%d',i),'providerGen',1,'name','lookup','input',json_object())) FROM n`,
    ).run(id);
    expect(store.watermark() - watermark).toBe(100_000);
    const after = measure();
    expect(after).toEqual(before);
    expect(after.tick).toHaveLength(3);
    for (const index of ['records_live_calls', 'records_working_tasks', 'records_call_key']) {
      const sql = [...after.tick, ...after.lookup].find((statement) => statement.includes(index))!;
      const bindings =
        index === 'records_call_key' ? [id, '', request.scope, request.providerCallId] : [id];
      const plan = db.query(`EXPLAIN QUERY PLAN ${sql}`).all(...bindings) as { detail: string }[];
      expect(plan.map(({ detail }) => detail).join(' ')).toContain(
        `SEARCH records USING INDEX ${index}`,
      );
    }
  } finally {
    idle.dispose();
    store.close();
  }
});

test('retention processes bounded batches during uptime and preserves transcript and correlation', () => {
  const time = virtualTime();
  let now = '2026-10-01T00:00:00Z';
  const { store, db, ids } = harness(database(), { now: () => now });
  const { id } = store.create('/test');
  const journal = new ToolCalls(store, id, ids);
  const call = {
    scope: 'test',
    providerGen: 0,
    providerCallId: 'original',
    name: 'lookup',
    input: {},
  };
  journal.prepare(call);
  store.transcript(id, { role: 'user', text: 'keep me', origin: 'typed', hearing: 'received' });
  for (let i = 0; i < 1024; i++) store.recordEvent(id, 'test.old', {});
  const expired = store.watermark();
  const retention = eventRetention(store, time.scheduler);
  try {
    retention.start();
    time.advance(1);
    expect(store.events(0)).toHaveLength(expired);
    now = '2026-11-02T00:00:00Z';
    store.recordEvent(id, 'test.current', {});
    time.advance(60 * 60 * 1000);
    expect(db.query('SELECT count(*) AS count FROM events').get()).toEqual({
      count: expired + 1 - 512,
    });
    time.advance(50);
    expect(store.events(expired).map(({ type }) => type)).toEqual(['test.current']);
    expect(() => store.events(0)).toThrow('cursor expired');
    expect(store.conversations.history(id)[0]?.text).toBe('keep me');
    expect(journal.prepare(call).fresh).toBe(false);
  } finally {
    retention.close();
    expect(time.pending).toBe(0);
    store.close();
  }
});

test('stream fragments write only the suffix and restart preserves the last partial response', () => {
  const { store, db } = harness();
  const { id, conversationId } = store.create('/test');
  const message = {
    id: parseId('txt', 'txt_' + '1'.repeat(26)),
    conversationId,
    state: 'running' as const,
    input: { text: 'start' },
  };
  try {
    store.typed.put(id, message);
    for (let i = 0; i < 2048; i++)
      store.typed.delta({ id: message.id, position: i * 2, text: '🚀' }, false);
    expect(
      db.query('SELECT count(*) AS count, sum(length(text)) AS size FROM typed_output').get(),
    ).toEqual({ count: 2048, size: 2048 });
    expect(db.query('SELECT value FROM typed_inputs').get()).toEqual({
      value: JSON.stringify(message),
    });
    store.typed.delta({ id: message.id, position: 1024, text: ' correction' }, true);
    const response = '🚀'.repeat(512) + ' correction';
    expect(store.typed.active(id)).toEqual([{ ...message, response }]);
    expect(store.typed.recover()).toMatchObject([
      { session: id, message: { state: 'interrupted', response } },
    ]);
    expect(store.typed.get(message.id)?.response).toBe(response);
    expect(db.query('SELECT count(*) AS count FROM typed_output').get()).toEqual({ count: 0 });
  } finally {
    store.close();
  }
});

test('priority throttling compares creation instants across UTC offsets', () => {
  const { store, ids } = harness();
  const { id } = store.create('/test');
  const notify = (createdAt: string) =>
    store.putRecord({
      id: parseId('msg', ids.next('msg')),
      sessionId: id,
      state: 'queued',
      data: { principal: 'fixture', requestedPriority: 'now', createdAt },
    });
  const since = '2026-12-10T12:00:00.000Z';
  try {
    notify('2026-12-10T12:15:00+01:00');
    notify('2026-12-10T06:01:00-06:00');
    notify('2026-12-10T12:02:00Z');
    expect(store.recentPriorityAtLimit(id, 'fixture', since)).toBe(false);
    notify('2026-12-10T12:03:00Z');
    expect(store.recentPriorityAtLimit(id, 'fixture', since)).toBe(true);
  } finally {
    store.close();
  }
});
