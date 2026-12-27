import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { trace } from '@ovh/server';
import { traceWorld } from '../unit/trace-fixture';

/** Events of other work: what fills a long used database. */
function fill(path: string, session: string, count: number) {
  const db = new Database(path);
  db.query(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < ?1)
    INSERT INTO events(session_id,time,value)
    SELECT ?2, '2026-12-10T12:00:00.000Z', json_object(
      'schemaVersion', 1, 'seq', i, 'time', '2026-12-10T12:00:00.000Z',
      'type', CASE i % 4 WHEN 0 THEN 'record.changed' WHEN 1 THEN 'mcp.observation'
        WHEN 2 THEN 'conversation.message_delta' ELSE 'live.transcript' END,
      'sessionId', ?2, 'source', 'audio', 'refs', json_array(), 'clientGen', 0,
      'providerGen', 0,
      'data', json_object('id', 'call_other', 'callId', 'call_other',
        'text', hex(zeroblob(150))))
    FROM n`,
  ).run(count, session);
  db.close();
}

test('a million events of other work do not hide one call or the newest twenty', async () => {
  const w = traceWorld();
  try {
    await w.call();
    const ids: string[] = [];
    for (let i = 0; i < 18; i++) ids.push((await w.request('answer')).id);
    // Two task notices of one batch, whose first attempt the model's receipt names.
    for (let i = 0; i < 2; i++) ids.push((await w.request('answer', 'agent_submit', {})).id);
    for (const record of w.store.records(w.sessionId))
      if (record.id.startsWith('task_'))
        w.task(record.id, 'completed', { noticePending: true, backendSessionId: 'backend' });
    w.announce();
    w.acknowledge();
    fill(w.path, w.sessionId, 1_000_000);
    const options = { home: w.home, cwd: w.root };
    const timed = (id?: string) => {
      const start = performance.now();
      const output = trace(options, { id });
      const seconds = (performance.now() - start) / 1000;
      console.log(`trace ${id ? 'of one call' : 'list'}: ${seconds.toFixed(2)} s`);
      return { output, seconds };
    };
    // The calls are the oldest events, so every read covers the whole table.
    const one = timed(ids[0]);
    const list = timed();
    expect(one.output).toContain('result stored');
    expect(list.output).toContain('notice accepted by the model');
    expect(list.output.split('\n')).toHaveLength(21);
    expect(one.seconds).toBeLessThan(15);
    expect(list.seconds).toBeLessThan(30);
    // Twenty voice calls after that history: each reads only its own span.
    const db = new Database(w.path);
    const after = Date.parse('2026-12-10T13:00:00.000Z');
    for (let i = 0; i < 20; i++)
      db.query('INSERT INTO conversation_calls VALUES (?,?,0,?,?,1)').run(
        w.sessionId,
        `voice-${i}`,
        after + i * 60_000,
        after + i * 60_000 + 1000,
      );
    db.close();
    const start = performance.now();
    const calls = trace(options, { calls: true });
    const seconds = (performance.now() - start) / 1000;
    console.log(`trace calls: ${seconds.toFixed(2)} s`);
    expect(calls).toContain('voice-19');
    expect(seconds).toBeLessThan(5);
  } finally {
    w.close();
  }
}, 120_000);
