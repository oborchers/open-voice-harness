import { expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import type { AcpOutputEntry } from '@ovh/core/contracts';
import { harness } from './helpers';
import { timers } from './agent-helper';

function outputFixture() {
  const { store, ids, db } = harness();
  const task = () => {
    const session = store.create('/acp-output');
    const id = parseId('task', ids.next('task'));
    store.putRecord({
      id,
      sessionId: session.id,
      conversationId: session.conversationId,
      state: 'starting',
      data: { agent: 'test', title: 'Read paged output' },
    });
    return { id, sessionId: session.id };
  };
  return { store, db, task };
}

test('ACP output batches small updates and pages long records without splitting Unicode', () => {
  const { store, task, db } = outputFixture();
  try {
    const { id } = task();
    const output = store.acpOutput;
    const timer = timers();
    const writer = output.writer(id, timer.scheduler);
    const first: AcpOutputEntry = { phase: 'turn', update: '🐈'.repeat(40_000) };
    const last: AcpOutputEntry = { phase: 'turn', result: { stopReason: 'end_turn' } };
    expect(output.page(id)).toEqual({
      output: '',
      total: 0,
      nextOffset: null,
      outputTruncated: false,
      view: 'acp',
    });
    writer.write(first);
    expect(timer.jobs.size).toBe(0);
    writer.write(last);
    writer.write({ phase: 'setup' });
    expect(timer.jobs.size).toBe(1);
    expect(output.page(id).total).toBe(JSON.stringify(first).length + 1);
    timer.fire();
    writer.flush();
    const expected =
      [first, last, { phase: 'setup' }].map((item) => JSON.stringify(item)).join('\n') + '\n';
    const page = output.page(id, 0, expected.length);
    expect(page.output.length).toBeLessThanOrEqual(16_000);
    expect(page.total).toBe(expected.length);
    expect(output.page(id, page.nextOffset!).output).toBe(
      expected.slice(page.nextOffset!, page.nextOffset! + 16_000),
    );
    expect(output.page(id, expected.indexOf('🐈'), 1).output).toBe('🐈');
    expect(output.page(id, expected.length + 100)).toMatchObject({
      output: '',
      total: expected.length,
      nextOffset: null,
    });
  } finally {
    db.close();
  }
});

test('paging uses stored chunk positions at Unicode boundaries', () => {
  const { store, task, db } = outputFixture();
  try {
    const { id } = task();
    const row = 'x'.repeat(4097) + '🐈';
    db.query('INSERT INTO acp_output_text(id,value) VALUES(1,?)').run(row);
    db.query('INSERT INTO acp_output VALUES(?,?,?,?)').run(id, 0, row.length, 1);
    expect(store.acpOutput.page(id, 4097, 1)).toMatchObject({ output: '🐈', nextOffset: null });
    expect(store.acpOutput.page(id, 4098, 1)).toMatchObject({ output: '🐈', nextOffset: null });
  } finally {
    db.close();
  }
});

test('the replay shares persisted payloads and removal clears the last reference', () => {
  const { store, task, db } = outputFixture();
  try {
    const first = task();
    const second = task();
    const timer = timers();
    const seen = {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Original reply' },
    };
    const live = store.acpOutput.writer(first.id, timer.scheduler);
    live.write({ phase: 'turn', update: seen });
    live.flush();
    const replay = store.acpOutput.writer(second.id, timer.scheduler);
    replay.write({ phase: 'history', update: seen });
    replay.flush();
    const texts = () => db.query('SELECT value FROM acp_output_text ORDER BY id').all();
    expect(texts()).toHaveLength(3);
    store.conversations.remove(first.sessionId);
    expect(store.acpOutput.page(first.id).output).toBe('');
    expect(store.acpOutput.page(second.id).output).toBe(
      JSON.stringify({ phase: 'history', update: seen }) + '\n',
    );
    expect(texts()).toHaveLength(2);
    store.conversations.remove(second.sessionId);
    expect(texts()).toEqual([]);
  } finally {
    db.close();
  }
});
