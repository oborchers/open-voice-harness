import { expect, test } from 'bun:test';
import { migrations } from '../../packages/core/src/migrations';
import { initializeVersionedSchema } from '../../packages/core/src/sqlite-schema';
import { database } from './helpers';

const session = 'ses_00000000000000000000000001';
const id = (prefix: string, n: number) => `${prefix}_${String(n).padStart(26, '0')}`;
const attemptData = (messageId: string, extra: object = {}) => ({
  messageId,
  callGen: 1,
  clientGen: 1,
  providerGen: 1,
  playbackEpoch: 0,
  createdAt: '2026-12-10T12:00:00.000Z',
  ...extra,
});

function legacy() {
  const db = database();
  initializeVersionedSchema(
    db,
    migrations.filter(({ version }) => version <= 18),
  );
  db.query('INSERT INTO sessions(id,folder,value) VALUES(?,?,?)').run(session, '/folder', '{}');
  const put = (recordId: string, state: string, data: object) =>
    db
      .query('INSERT INTO records(id,session_id,value) VALUES(?,?,?)')
      .run(recordId, session, JSON.stringify({ id: recordId, sessionId: session, state, data }));
  return { db, put };
}

const read = (db: ReturnType<typeof database>, recordId: string) => {
  const row = db.query('SELECT value FROM records WHERE id=?').get(recordId) as { value: string };
  return JSON.parse(row.value) as { state: string; data: Record<string, unknown> };
};

test('stored delivery states map onto the three stages', () => {
  const { db, put } = legacy();
  const message = (n: number, state: string, extra: object = {}) =>
    put(id('msg', n), state, { type: 'notify', text: 'Update', ...extra });
  message(1, 'heard');
  message(2, 'context_accepted');
  message(3, 'uncertain');
  message(4, 'uncertain');
  message(5, 'uncertain', { callEnded: true });
  message(6, 'queued');
  put(id('att', 1), 'uncertain', attemptData(id('msg', 3), { transportAccepted: true }));
  put(id('att', 2), 'uncertain', attemptData(id('msg', 4)));
  put(id('att', 3), 'uncertain', attemptData(id('msg', 5), { accepted: true }));
  put(
    id('att', 4),
    'heard',
    attemptData(id('msg', 1), {
      accepted: true,
      evidence: { accepted: true },
      progress: { rendered: 100 },
    }),
  );
  put(id('att', 5), 'context_accepted', attemptData(id('msg', 2), { accepted: true }));
  put(id('att', 6), 'pending', attemptData(id('msg', 6), { transportAccepted: true }));
  put(id('att', 7), 'interrupted', attemptData(id('msg', 6), { interruptionReason: 'speech' }));
  put(id('att', 8), 'uncertain', attemptData(id('msg', 6), { interruptionReason: 'speech' }));

  initializeVersionedSchema(db, migrations);

  expect([1, 2, 3, 4, 5, 6].map((n) => read(db, id('msg', n)).state)).toEqual([
    'accepted',
    'accepted',
    'accepted',
    'queued',
    'accepted',
    'queued',
  ]);
  // A message that the model accepted is done, also when the call-bound marker was set.
  expect(read(db, id('msg', 5)).data).not.toHaveProperty('callEnded');
  expect(read(db, id('att', 1))).toMatchObject({
    state: 'accepted',
    data: { accepted: true, spoken: true },
  });
  expect(read(db, id('att', 2))).toMatchObject({ state: 'interrupted', data: { spoken: true } });
  expect(read(db, id('att', 2)).data).not.toHaveProperty('accepted');
  expect(read(db, id('att', 3)).state).toBe('accepted');
  for (const n of [4, 5]) expect(read(db, id('att', n))).toMatchObject({ state: 'accepted' });
  expect(read(db, id('att', 6))).toMatchObject({ state: 'pending', data: { accepted: true } });
  expect(read(db, id('att', 7))).toMatchObject({
    state: 'interrupted',
    data: { interruptionReason: 'speech' },
  });
  // A confirmed speech interruption keeps its retry: no spoken mark.
  expect(read(db, id('att', 8))).toMatchObject({
    state: 'interrupted',
    data: { interruptionReason: 'speech' },
  });
  expect(read(db, id('att', 8)).data).not.toHaveProperty('spoken');
  for (const n of [1, 2, 3, 4, 5, 6, 7])
    for (const key of ['evidence', 'progress', 'transportAccepted'])
      expect(read(db, id('att', n)).data).not.toHaveProperty(key);
  expect(db.query('PRAGMA foreign_key_check').all()).toEqual([]);
});

test('the message indexes follow the new states', () => {
  const { db } = legacy();
  initializeVersionedSchema(db, migrations);
  const sql = (name: string) =>
    (db.query('SELECT sql FROM sqlite_master WHERE name=?').get(name) as { sql: string }).sql;
  expect(sql('records_queued_messages')).toContain("state='queued'");
  expect(sql('records_open_messages')).toContain("state<>'accepted'");
  for (const name of ['records_queued_messages', 'records_open_messages'])
    expect(sql(name)).not.toMatch(/heard|context_accepted|uncertain/);
});
