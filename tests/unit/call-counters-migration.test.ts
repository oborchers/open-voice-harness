import { expect, test } from 'bun:test';
import { migrations } from '../../packages/core/src/migrations';
import { initializeVersionedSchema } from '../../packages/core/src/sqlite-schema';
import { database } from './helpers';

const session = 'ses_00000000000000000000000001';
const id = (prefix: string, n: number) => `${prefix}_${String(n).padStart(26, '0')}`;

function earlier(voice: object) {
  const db = database();
  initializeVersionedSchema(
    db,
    migrations.filter(({ version }) => version <= 20),
  );
  db.query('INSERT INTO sessions(id,folder,value) VALUES(?,?,?)').run(session, '/folder', '{}');
  db.query('INSERT INTO voice_state VALUES(?,?)').run(session, JSON.stringify(voice));
  db.query('INSERT INTO conversation_calls VALUES(?,?,?,?,?,?)').run(
    session,
    'call-two',
    0,
    1,
    2,
    1,
  );
  const put = (recordId: string, state: string, data: object) =>
    db
      .query('INSERT INTO records(id,session_id,value) VALUES(?,?,?)')
      .run(recordId, session, JSON.stringify({ id: recordId, sessionId: session, state, data }));
  return { db, put };
}
const read = (db: ReturnType<typeof database>, recordId: string) =>
  JSON.parse(
    (db.query('SELECT value FROM records WHERE id=?').get(recordId) as { value: string }).value,
  ) as {
    data: Record<string, unknown>;
  };
const attempt = (messageId: string, extra: object = {}) => ({
  messageId,
  callGen: 2,
  clientGen: 3,
  providerGen: 1,
  playbackEpoch: 0,
  createdAt: '2026-12-10T12:00:00.000Z',
  ...extra,
});

test('generation counters become call IDs and a resume watermark', () => {
  const { db, put } = earlier({ token: 'x', callGen: 2, deliveryGen: 3, awayAt: null });
  put(id('msg', 1), 'queued', { type: 'notify', text: 'Current', deliveryCallGen: 3 });
  put(id('msg', 2), 'queued', { type: 'notify', text: 'Old', deliveryCallGen: 1 });
  put(id('msg', 3), 'queued', {
    type: 'notify',
    text: 'Between',
    deliveryCallGen: 2,
    nextCallGen: 3,
  });
  put(id('msg', 4), 'queued', {
    type: 'notify',
    text: 'After',
    deliveryCallGen: 3,
    nextCallGen: 4,
  });
  put(id('msg', 5), 'queued', { type: 'notify', text: 'Resumed', deliveryCallGen: 3 });
  put(id('att', 1), 'interrupted', attempt(id('msg', 5), { beforeResume: true }));
  put(id('att', 2), 'interrupted', attempt(id('msg', 5), { beforeResume: true }));
  put(id('att', 3), 'pending', attempt(id('msg', 5)));
  put(id('att', 4), 'interrupted', attempt(id('msg', 1), { callGen: 1 }));
  put(id('req', 1), 'open', { input: {}, deliveryCallGen: 3 });
  put(id('req', 2), 'open', { input: {}, deliveryCallGen: 2 });

  initializeVersionedSchema(db, migrations);

  const voice = JSON.parse(
    (db.query('SELECT value FROM voice_state').get() as { value: string }).value,
  ) as Record<string, unknown>;
  expect(voice).toMatchObject({
    token: 'x',
    callId: 'call-two',
    previousCallId: 'earlier-previous',
  });
  expect(voice).not.toHaveProperty('callGen');
  expect(voice).not.toHaveProperty('deliveryGen');
  expect(read(db, id('msg', 1)).data).toEqual({
    type: 'notify',
    text: 'Current',
    callId: 'call-two',
  });
  expect(read(db, id('msg', 2)).data).toMatchObject({ callId: 'earlier-stale' });
  expect(read(db, id('msg', 3)).data).toMatchObject({
    callId: 'earlier-previous',
    betweenCalls: true,
  });
  expect(read(db, id('msg', 4)).data).toMatchObject({ callId: 'call-two', betweenCalls: true });
  expect(read(db, id('msg', 5)).data).toMatchObject({ resumedAfter: id('att', 2) });
  expect(read(db, id('att', 1)).data).toEqual({
    messageId: id('msg', 5),
    callId: 'call-two',
    providerGen: 1,
    playbackEpoch: 0,
    createdAt: '2026-12-10T12:00:00.000Z',
  });
  expect(read(db, id('att', 4)).data).toMatchObject({ callId: 'earlier-stale' });
  expect(read(db, id('req', 1)).data).toMatchObject({ callId: 'call-two' });
  expect(read(db, id('req', 2)).data).toMatchObject({ callId: 'earlier-stale' });
});

test('a conversation that never had voice state is converted too', () => {
  const { db, put } = earlier({ token: '', callGen: 0 });
  db.query('DELETE FROM voice_state').run();
  db.query('DELETE FROM conversation_calls').run();
  put(id('msg', 1), 'queued', { type: 'notify', text: 'Typed', deliveryCallGen: 0 });
  put(id('req', 1), 'open', { input: {}, deliveryCallGen: 0 });

  initializeVersionedSchema(db, migrations);

  expect(db.query('SELECT 1 FROM voice_state').get()).toBeNull();
  expect(read(db, id('msg', 1)).data).toEqual({ type: 'notify', text: 'Typed' });
  expect(read(db, id('req', 1)).data).toEqual({ input: {} });
});

test('a conversation without a call keeps its first-call leniency', () => {
  const { db, put } = earlier({ token: '', callGen: 0 });
  db.query('DELETE FROM conversation_calls').run();
  put(id('msg', 1), 'queued', { type: 'notify', text: 'Before any call', deliveryCallGen: 0 });

  initializeVersionedSchema(db, migrations);

  const voice = JSON.parse(
    (db.query('SELECT value FROM voice_state').get() as { value: string }).value,
  ) as Record<string, unknown>;
  expect(voice).toMatchObject({ callId: '', previousCallId: '' });
  expect(read(db, id('msg', 1)).data).not.toHaveProperty('callId');
});
