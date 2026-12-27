import { expect, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { conversationId, OperatorInbox } from '@ovh/core';
import { trace } from '@ovh/server';
import { main } from '../../apps/cli';
import type { Trace } from '../../packages/server/src/ingress/trace';
import { traceWorld } from './trace-fixture';

type World = ReturnType<typeof traceWorld>;
const options = (w: World) => ({ home: w.home, cwd: w.root });
const read = (w: World, id: string) => JSON.parse(trace(options(w), id, true)) as Trace;
const words = (result: Trace) => result.stages.map(({ label, status }) => `${status}: ${label}`);
const missing = (result: Trace) =>
  result.firstMissing && `${result.firstMissing.status}: ${result.firstMissing.label}`;

test('a result that arrives after hangup and restart is one chain under its call', async () => {
  const w = traceWorld();
  try {
    await w.call();
    const { id } = await w.request('later');
    w.hangUp();
    w.restart();
    await w.complete(id);
    await w.call('second');
    await w.request('answer', 'status', { id });
    const result = read(w, id);
    expect(words(result)).toEqual([
      'confirmed: requested',
      'confirmed: started',
      'confirmed: sent to the MCP server',
      'confirmed: MCP server responded',
      'confirmed: server accepted a task',
      'confirmed: server finished the task',
      'confirmed: result stored',
      'confirmed: notice queued',
      'open: notice handed to the voice session',
      'confirmed: named by a later status call',
      'no evidence: what it returned reached the model',
    ]);
    expect(missing(result)).toBe('open: notice handed to the voice session');
    expect(result.lastProof?.label).toBe('notice queued');
    expect(read(w, w.messageOf(id)).id).toBe(id);
  } finally {
    w.close();
  }
});

test('context and announcement reach a running call and are accepted by their own receipts', async () => {
  const w = traceWorld();
  try {
    await w.call();
    const { id } = await w.request('later');
    await w.complete(id);
    w.acknowledge();
    expect(w.announce()).toBe(true);
    const attempt = w.runtime.injected[0]!;
    expect(words(read(w, id)).at(-1)).toBe('open: notice accepted by the model');
    w.acknowledge();
    const result = read(w, attempt);
    expect(result.id).toBe(id);
    expect(words(result).slice(-5)).toEqual([
      'confirmed: result handed to the voice session',
      'confirmed: result accepted by the model',
      'confirmed: notice queued',
      'confirmed: notice handed to the voice session',
      'confirmed: notice accepted by the model',
    ]);
    expect(result.firstMissing).toBeNull();
    expect(trace(options(w), id)).toContain('Nothing missing.');
  } finally {
    w.close();
  }
});

test('Gemini shows the handoff to the page and no acceptance', async () => {
  const w = traceWorld('gemini-live');
  try {
    await w.call();
    const direct = await w.request('answer');
    expect(missing(read(w, direct.id))).toBe('not observable: tool result accepted by the model');
    const { id } = await w.request('later');
    await w.complete(id);
    w.acknowledge();
    w.announce();
    w.acknowledge();
    const result = read(w, id);
    expect(words(result)).toContain('confirmed: result handed to the browser page');
    expect(words(result)).not.toContain('confirmed: notice accepted by the model');
    expect(missing(result)).toBe('not observable: notice accepted by the model');
  } finally {
    w.close();
  }
});

test('twenty calls of the same tool keep their own paths', async () => {
  const w = traceWorld();
  try {
    await w.call();
    const calls: string[] = [];
    for (let i = 0; i < 20; i++) calls.push((await w.request('later')).id);
    for (const id of [...calls].reverse()) await w.complete(id);
    const messages = calls.map((id) => w.messageOf(id));
    calls.forEach((id, index) => {
      const json = trace(options(w), id, true);
      expect(JSON.parse(json).related).toEqual([messages[index]]);
      for (const other of [...calls, ...messages])
        if (other !== id && other !== messages[index]) expect(json).not.toContain(other);
    });
    const list = JSON.parse(trace(options(w), undefined, true)) as Trace[];
    expect(list.map((entry) => entry.id)).toEqual([...calls].reverse());
    expect(trace(options(w)).split('\n')).toHaveLength(21);
  } finally {
    w.close();
  }
});

test('denial, lost response, late success and cancellation are four different statements', async () => {
  const w = traceWorld();
  try {
    await w.call();
    const denied = await w.request('denied');
    const lost = await w.request('lost');
    const late = await w.request('later');
    const cancelled = await w.request('later');
    await w.complete(late.id);
    await w.runtime.tasks.cancel(cancelled.id);
    expect(missing(read(w, denied.id))).toBe('failed: started');
    expect(read(w, denied.id).firstMissing?.detail).toBe('denied before it ran');
    expect(missing(read(w, lost.id))).toBe('no evidence: MCP server responded');
    expect(words(read(w, late.id))).toContain('confirmed: result stored');
    expect(read(w, late.id).stages.find(({ key }) => key === 'finished')?.status).toBe('confirmed');
    expect(read(w, cancelled.id).stages.find(({ key }) => key === 'finished')).toMatchObject({
      status: 'failed',
      detail: 'cancelled',
    });
  } finally {
    w.close();
  }
});

test('a queued notice whose result was read is not waiting', async () => {
  const w = traceWorld();
  try {
    await w.call();
    const { id } = await w.request('later');
    w.hangUp();
    await w.complete(id);
    expect(missing(read(w, id))).toBe('open: notice handed to the voice session');
    w.runtime.tasks.detail(id, 0);
    const result = read(w, id);
    expect(result.firstMissing).toBeNull();
    expect(result.stages.find(({ key }) => key === 'announced')).toMatchObject({
      status: 'open',
      settled: true,
    });
    expect(result.notes.join(' ')).toContain('Marked read');
  } finally {
    w.close();
  }
});

test('archiving keeps the path, deleting the conversation removes it', async () => {
  const w = traceWorld();
  try {
    const { id } = await w.request('answer');
    w.store.conversations.organize(w.root, conversationId(w.sessionId), { archived: true });
    expect(read(w, id).conversationId).toBe(conversationId(w.sessionId));
    w.store.transaction(() => w.store.conversations.remove(w.sessionId));
    expect(() => trace(options(w), id)).toThrow(`Not found: ${id}`);
    expect(trace(options(w))).toBe('No tool calls in the last 30 days.');
  } finally {
    w.close();
  }
});

test('an ID inside other text is no hit, and no text of the work appears', async () => {
  const w = traceWorld();
  try {
    await w.call();
    const { id } = await w.request('later');
    await w.request('answer', 'status', { id: `CANARY please check ${id}` });
    w.store.recordEvent(w.sessionId, 'conversation.message', { id: 'x', text: `CANARY ${id}` });
    await w.complete(id);
    const result = read(w, id);
    expect(result.stages.map(({ key }) => key)).not.toContain('asked');
    for (const output of [trace(options(w), id), trace(options(w), id, true), trace(options(w))])
      expect(output).not.toContain('CANARY');
  } finally {
    w.close();
  }
});

test('a read changes nothing and works beside a writing server', async () => {
  const w = traceWorld();
  try {
    await w.call();
    const { id } = await w.request('later');
    const files = () =>
      ['', '-wal']
        .filter((suffix) => existsSync(w.path + suffix))
        .map((suffix) => readFileSync(w.path + suffix));
    const before = files();
    trace(options(w), id);
    trace(options(w));
    expect(files()).toEqual(before);
    const writer = new Database(w.path);
    writer.exec('BEGIN IMMEDIATE');
    writer.query('UPDATE records SET value=value WHERE id=?').run(id);
    expect(read(w, id).id).toBe(id);
    writer.exec('COMMIT');
    writer.close();
    await w.complete(id);
    expect(words(read(w, id))).toContain('confirmed: result stored');
  } finally {
    w.close();
  }
});

test('after thirty days only the stored end state is shown, and the command says so', async () => {
  const w = traceWorld();
  try {
    await w.call();
    const { id } = await w.request('later');
    await w.complete(id);
    w.time.advance(31 * 24 * 60 * 60 * 1000);
    while (w.store.prune()) continue;
    const result = read(w, id);
    expect(result.notes).toContain(
      'Events are deleted after 30 days. Only the stored end state is shown.',
    );
    expect(words(result).slice(0, 5)).toEqual([
      'confirmed: requested',
      'confirmed: started',
      'confirmed: server accepted a task',
      'confirmed: server finished the task',
      'confirmed: result stored',
    ]);
    expect(result.stages[0]?.time).toBeUndefined();
  } finally {
    w.close();
  }
});

test('a question and a notice on their own show their delivery and their answer', async () => {
  const w = traceWorld();
  try {
    await w.call();
    const asked = w.runtime.messages.ask({
      sender: 'CANARY sender',
      question: 'CANARY question?',
      idempotency_key: 'one',
    }).message.id;
    const open = read(w, asked);
    expect(open.name).toBe('request');
    expect(open.id.startsWith('req_')).toBe(true);
    expect(words(open)).toContain('open: answered');
    await w.runtime.messages.answer(asked, 'CANARY yes');
    expect(words(read(w, open.id))).toContain('confirmed: answered');
    const notice = w.runtime.messages.notify({
      sender: 'CANARY sender',
      priority: 'silent',
      text: 'CANARY notice',
    }).message.id;
    const inbox = new OperatorInbox(w.store, w.root, w.time.clock);
    inbox.setRead(notice, {
      readState: 'read',
      readRevision: inbox.detail(notice, 0)!.item.readRevision!,
    });
    const result = read(w, notice);
    expect(result).toMatchObject({ id: notice, name: 'notice' });
    expect(words(result)).toEqual([
      'confirmed: notice queued',
      'open: notice handed to the voice session',
    ]);
    expect(trace(options(w), notice)).not.toContain('CANARY');
  } finally {
    w.close();
  }
});

test('the CLI prints one path, the list and JSON, and rejects other input', async () => {
  const w = traceWorld();
  const log = spyOn(console, 'log').mockImplementation(() => {});
  try {
    await w.call();
    const { id } = await w.request('answer');
    void main(['trace', id, '--home', w.home]);
    void main(['trace', '--home', w.home]);
    void main(['trace', '--json', id, '--home', w.home]);
    const [one, list, json] = log.mock.calls.map(([text]) => String(text));
    expect(one).toContain('First missing: tool result accepted by the model (no evidence).');
    expect(list).toContain('FIRST MISSING');
    expect((JSON.parse(json!) as Trace).id).toBe(id);
    expect(() => main(['trace', 'ses_00000000000000000000000001', '--home', w.home])).toThrow(
      'Trace a call_',
    );
    expect(() => main(['trace', 'call_00000000000000000000009999', '--home', w.home])).toThrow(
      'Not found',
    );
    expect(() => main(['trace', 'txt_00000000000000000000009999', '--home', w.home])).toThrow(
      'Not found',
    );
    const other = new Database(w.path);
    other.exec('PRAGMA user_version=99');
    other.close();
    expect(() => main(['trace', '--home', w.home])).toThrow('schema version 99');
  } finally {
    log.mockRestore();
    w.close();
  }
});
