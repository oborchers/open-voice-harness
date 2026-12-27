import { expect, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { conversationId, OperatorInbox } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import { trace } from '@ovh/server';
import { main } from '../../apps/cli';
import type { Trace } from '../../packages/server/src/ingress/trace';
import { traceWorld } from './trace-fixture';

type World = ReturnType<typeof traceWorld>;
const options = (w: World) => ({ home: w.home, cwd: w.root });
const read = (w: World, id: string) =>
  JSON.parse(trace(options(w), { id: id, json: true })) as Trace;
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
      'confirmed: dispatch to the MCP server started',
      'confirmed: MCP server responded',
      'confirmed: server accepted a task',
      'confirmed: server finished the task',
      'confirmed: result stored',
      'confirmed: notice queued',
      'open: notice handed to the voice session',
      'confirmed: named by a later status call',
      'no evidence: what it returned reached the model',
    ]);
    // The later fetch is the furthest step. What it returned has no receipt.
    expect(result.lastProof?.label).toBe('named by a later status call');
    expect(missing(result)).toBe('no evidence: what it returned reached the model');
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
    expect(trace(options(w), { id: id })).toContain('Nothing missing.');
  } finally {
    w.close();
  }
});

test('Gemini shows the handoff to the page and no acceptance', async () => {
  const w = traceWorld('gemini-live');
  try {
    await w.call();
    const direct = await w.request('answer');
    w.deliver(direct.id);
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
      const json = trace(options(w), { id: id, json: true });
      expect((JSON.parse(json) as Trace).related).toEqual([messages[index]!]);
      for (const other of [...calls, ...messages])
        if (other !== id && other !== messages[index]) expect(json).not.toContain(other);
    });
    const list = JSON.parse(trace(options(w), { json: true })) as Trace[];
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
    // The end of a task waits a few seconds for the server to confirm it.
    const ending = w.runtime.tasks.cancel(cancelled.id);
    for (let second = 0; second < 6; second++) await w.tick();
    await ending;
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
    expect(() => trace(options(w), { id: id })).toThrow(`Not found: ${id}`);
    expect(trace(options(w))).toBe('No tool calls.');
  } finally {
    w.close();
  }
});

test('an accepted result stays the furthest proof, also before its notice was spoken', async () => {
  const w = traceWorld();
  try {
    await w.call();
    const { id } = await w.request('later');
    await w.complete(id);
    w.acknowledge();
    const result = read(w, id);
    expect(result.lastProof?.label).toBe('result accepted by the model');
    expect(missing(result)).toBe('open: notice handed to the voice session');
  } finally {
    w.close();
  }
});

test('an open wait says since when, and when the server last answered', async () => {
  const w = traceWorld();
  try {
    await w.call();
    const { id } = await w.request('later');
    const open = () => trace(options(w), { id: id, asOf: w.time.clock.now() });
    // Before the first answer on the record, the recorded observations count.
    for (const reason of ['response_received', 'response_received'])
      w.store.recordEvent(w.sessionId, 'mcp.observation', { callId: id, phase: 'task', reason });
    const observed = w.time.clock.now().slice(11, 16);
    expect(open()).toContain(`2 status polls answered, from ${observed} to ${observed}.`);
    await w.tick(4 * 60 * 60 * 1000);
    const answered = w.time.clock.now().slice(11, 16);
    await w.tick(100);
    expect(open()).toContain(`(open for 4 h, last answered ${answered}).`);
    expect(open()).toContain(`1 status poll answered, last at ${answered}.`);
    expect(trace(options(w), { id: undefined, asOf: w.time.clock.now() })).toContain(
      'open for 4 h',
    );
    w.runtime.tasks.close();
    await w.tick(3 * 24 * 60 * 60 * 1000);
    expect(open()).toContain(`open for 3 d, last answered 12-10 ${answered}`);
  } finally {
    w.close();
  }
});

test('an unknown outcome stays the gap behind a notice that cannot be observed', async () => {
  const w = traceWorld('gemini-live');
  try {
    await w.call();
    const call = await w.request('answer', 'agent_submit', {});
    w.deliver(call.id);
    const task = submittedBy(read(w, call.id));
    w.task(task, 'unknown', { ...running, noticePending: true });
    w.announce();
    w.acknowledge();
    expect(missing(read(w, task))).toBe('no evidence: agent finished');
  } finally {
    w.close();
  }
});

test('poll facts on the record count before the recorded observations', async () => {
  const w = traceWorld();
  try {
    await w.call();
    const { id } = await w.request('later');
    const record = w.store.record(id)!;
    const data = record.data as { remoteTask: object };
    const at = w.time.clock.now();
    const remoteTask = { ...data.remoteTask, polls: 12, lastAnsweredAt: at, changedAt: at };
    w.store.putRecord({ ...record, data: { ...data, remoteTask } } as never);
    const output = trace(options(w), { id: id, asOf: w.time.clock.now() });
    expect(output).toContain(`last answered ${at.slice(11, 16)}`);
    expect(output).toContain(`12 status polls answered, last at ${at.slice(11, 16)}.`);
  } finally {
    w.close();
  }
});

test('a model that went on after a direct result is a weaker proof than acceptance', async () => {
  const w = traceWorld();
  try {
    await w.call();
    const provider = (responseId: string, delegationId: string) =>
      w.store.recordEvent(w.sessionId, 'live.providerEvent', {
        type: 'providerEvent',
        providerGen: 0,
        eventType: 'x',
        responseId,
        delegationId,
      });
    const request = async (response: string) => {
      provider(response, `delegation-${response}`);
      const round = JSON.stringify([0, 'provider', response]);
      const { id } = await w.request('answer', 'notes__ask', { text: 'x' }, round);
      w.deliver(id);
      return id;
    };
    const stopped = await request('r1');
    const wentOn = await request('r2');
    // The same response again and another delegation are no continuation of the first call.
    provider('r1', 'delegation-r1');
    provider('r3', 'delegation-r2');
    expect(read(w, stopped).stages.map(({ key }) => key)).not.toContain('continued');
    expect(missing(read(w, stopped))).toBe('no evidence: tool result accepted by the model');
    const result = read(w, wentOn);
    expect(result.lastProof?.label).toBe('model continued afterwards');
    expect(result.firstMissing).toBeNull();
    expect(words(result)).toContain('no evidence: tool result accepted by the model');
  } finally {
    w.close();
  }
});

test('a tool result is sent, waits or is dropped, apart from the model taking it', async () => {
  const w = traceWorld();
  try {
    await w.call();
    const sent = async (
      outcomes: Parameters<World['deliver']>[1][],
      result?: (id: string) => string,
    ) => {
      const { id } = await w.request('answer');
      for (const outcome of outcomes) w.deliver(id, outcome, result?.(id) ?? id);
      return read(w, id).stages.find(({ key }) => key === 'resultSent');
    };
    expect(await sent([])).toMatchObject({ status: 'no evidence' });
    expect(await sent(['held', 'sent'])).toMatchObject({ status: 'confirmed' });
    expect(await sent(['sent', 'dropped'])).toMatchObject({ status: 'confirmed' });
    expect(await sent(['held'])).toMatchObject({ status: 'open', detail: 'held' });
    expect(await sent(['held', 'offered'])).toMatchObject({
      status: 'open',
      detail: 'offered to the page',
    });
    expect(await sent(['dropped'])).toMatchObject({ status: 'failed' });
    // A placeholder or an approval receipt is not the result of the call.
    expect(await sent(['sent'], (id) => `pending:provider-${id}`)).toMatchObject({
      status: 'no evidence',
    });
    expect(await sent(['sent'], (id) => `approval:${id}`)).toMatchObject({ status: 'no evidence' });
    const { id } = await w.request('answer');
    w.deliver(id);
    const result = read(w, id);
    expect(result.lastProof?.label).toBe('tool result sent to the model');
    expect(missing(result)).toBe('no evidence: tool result accepted by the model');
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
    for (const output of [
      trace(options(w), { id: id }),
      trace(options(w), { id: id, json: true }),
      trace(options(w)),
    ])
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
    trace(options(w), { id: id });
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
    expect(trace(options(w), { id: notice })).not.toContain('CANARY');
  } finally {
    w.close();
  }
});

const running = { startState: 'confirmed', backendSessionId: 'backend' };
const submittedBy = (result: Trace) =>
  parseId(
    'task',
    result.related.find((id) => id.startsWith('task_'))!,
  );

test('an agent task and the call that submitted it are one path', async () => {
  const w = traceWorld();
  try {
    await w.call();
    const call = await w.request('answer', 'agent_submit', {});
    w.deliver(call.id);
    const task = submittedBy(read(w, call.id));
    const stage = (key: string) => read(w, task).stages.find((entry) => entry.key === key);
    expect(missing(read(w, task))).toBe('open: agent started');
    w.task(task, 'accepted');
    expect(stage('agentStarted')).toMatchObject({ status: 'no evidence' });
    w.task(task, 'running', running);
    expect(missing(read(w, task))).toBe('open: agent finished');
    w.task(task, 'waiting_input', running);
    expect(stage('agentFinished')).toMatchObject({ detail: 'waiting input' });
    w.task(task, 'unknown', running);
    expect(stage('agentFinished')).toMatchObject({ status: 'no evidence' });
    const refused = w.id('task');
    w.task(refused, 'failed', { startError: 'CANARY error' });
    expect(missing(read(w, refused))).toBe('failed: agent started');
    w.task(task, 'completed', { ...running, noticePending: true });
    w.announce();
    w.acknowledge();
    const result = read(w, task);
    expect(result).toMatchObject({ id: task, name: 'agent_submit', firstMissing: null });
    expect(result.related[0]).toBe(call.id);
    expect(words(result)).toEqual([
      'confirmed: requested',
      'confirmed: started',
      'confirmed: submission answered',
      'confirmed: tool result sent to the model',
      'no evidence: tool result accepted by the model',
      'confirmed: task submitted',
      'confirmed: agent started',
      'confirmed: agent finished',
      'confirmed: notice queued',
      'confirmed: notice handed to the voice session',
      'confirmed: notice accepted by the model',
    ]);
    expect(trace(options(w), { id: task })).not.toContain('CANARY');
  } finally {
    w.close();
  }
});

test('notices that one receipt covers are accepted together', async () => {
  const w = traceWorld();
  try {
    await w.call();
    const tasks: string[] = [];
    for (let i = 0; i < 2; i++) {
      const call = await w.request('answer', 'agent_submit', {});
      tasks.push(submittedBy(read(w, call.id)));
    }
    for (const task of tasks) w.task(task, 'completed', { ...running, noticePending: true });
    w.announce();
    expect(w.runtime.injected).toHaveLength(1);
    w.acknowledge();
    for (const task of tasks)
      expect(words(read(w, task)).at(-1)).toBe('confirmed: notice accepted by the model');
  } finally {
    w.close();
  }
});

test('a call that waits for approval is listed and keeps its history after the answer', async () => {
  const w = traceWorld();
  try {
    await w.call();
    const waiting = await w.request('approval');
    expect(trace(options(w))).toContain(waiting.id);
    expect(missing(read(w, waiting.id))).toBe('open: approval');
    w.runtime.decide();
    await waiting.result;
    expect(words(read(w, waiting.id)).slice(0, 3)).toEqual([
      'confirmed: requested',
      'confirmed: approval',
      'confirmed: started',
    ]);
    const refused = await w.request('approval');
    w.runtime.decide('CANARY no');
    await refused.result;
    expect(missing(read(w, refused.id))).toBe('failed: approval');
  } finally {
    w.close();
  }
});

test('a request that the server refused was not sent', async () => {
  const w = traceWorld();
  try {
    await w.call();
    const { id } = await w.request('refused');
    expect(missing(read(w, id))).toBe('failed: dispatch to the MCP server started');
  } finally {
    w.close();
  }
});

test('an agent task without a call is traced', () => {
  const w = traceWorld();
  try {
    const id = w.id('task');
    w.task(id, 'queued', { requester: 'token' });
    const result = read(w, id);
    expect(result).toMatchObject({ id, name: 'agent task' });
    expect(missing(result)).toBe('open: agent started');
    w.time.advance(2 * 60 * 60 * 1000);
    expect(trace(options(w), { id: id, asOf: w.time.clock.now() })).toContain(
      'agent started (open for 2 h)',
    );
  } finally {
    w.close();
  }
});

test('a delivered notice hides no unknown outcome, and an old read mark covers no new one', async () => {
  const w = traceWorld();
  try {
    await w.call();
    const call = await w.request('answer', 'agent_submit', {});
    const task = submittedBy(read(w, call.id));
    const outcome = (state: 'unknown' | 'completed') => {
      w.task(task, state, { ...running, noticePending: true });
      w.store.transcript(w.sessionId, {
        role: 'agent',
        origin: 'agent',
        hearing: 'uncertain',
        text: `CANARY ${state}`,
        taskId: task,
        toolEvent: { kind: 'agent_result', source: 'worker', tool: 'agent_submit', state },
      });
    };
    outcome('unknown');
    w.announce();
    w.acknowledge();
    expect(missing(read(w, task))).toBe('no evidence: agent finished');
    w.store.inbox.read.conveyedOutcome(w.sessionId, task, 'agent_result');
    expect(read(w, task).notes.join(' ')).toContain('Marked read');
    w.hangUp();
    outcome('completed');
    const notices = read(w, task);
    expect(notices.lastProof?.label).toBe('notice accepted by the model');
    expect(words(notices)).toContain('confirmed: agent finished');
  } finally {
    w.close();
  }
});

test('a typed message shows its calls and its reply', async () => {
  const w = traceWorld();
  try {
    const done = await w.typed('completed');
    const result = read(w, done.id);
    expect(words(result)).toEqual([
      'confirmed: typed message accepted',
      'confirmed: called notes__ask',
      'confirmed: text reply completed',
    ]);
    expect(words(read(w, done.call))).toContain('confirmed: text reply completed');
    for (const [state, word] of [
      ['failed', 'failed: text reply completed'],
      ['running', 'open: text reply completed'],
      ['delivered', 'confirmed: typed words accepted by the call'],
    ] as const) {
      const typed = await w.typed(state);
      expect(words(read(w, typed.id)).at(-1)).toBe(word);
    }
    expect(trace(options(w), { id: done.id })).not.toContain('CANARY');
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
    w.deliver(id);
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
