import { statusArgs } from '../fixtures/tool-args';
import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { conversationId, taskText } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { ConversationView, ExternalAgentResult } from '@ovh/core/contracts';
import { createToken } from '@ovh/server';
import { startTestRuntime as start } from '../fixtures/runtime';
import { createRuntimeDatabase } from '../fixtures/runtime-database';
import { png } from '../fixtures/images';
import { waitAgentTask } from './agent-wait';
import { rpc } from './mcp-helper';

interface Call {
  method: string;
  params: {
    sessionId?: string;
    prompt?: { type: string; text: string }[];
    configId?: string;
    value?: string | boolean;
    type?: string;
    cwd?: string;
    mcpServers?: unknown[];
  };
}
interface Update {
  sessionUpdate: string;
  currentModeId?: string;
  content: { type: string; text: string; resource: { text: string; blob: string } };
  entries: { content: string }[];
}
interface Entry {
  phase: string;
  update?: Update;
}
type Page = Pick<ExternalAgentResult, 'output' | 'nextOffset' | 'total' | 'view'>;

const cleanup: (() => void)[] = [];
afterEach(() =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close()),
);

function fixture(variant = 'full', settings = '') {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-acp-session-')));
  const home = join(cwd, 'home');
  const log = join(cwd, 'messages.ndjson');
  mkdirSync(home);
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[auth]
mode="none"
[profile]
agent_process_limit=0
[profile.agent_jobs]
agents=["worker","other"]
[profile.agents.worker]
backend="acp"
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify([resolve('tests/fixtures/acp-session-peer.mjs'), log, variant])}
maxConcurrentTasks=0
queueLimit=0
startTimeoutMs=0
${settings}
[profile.agents.other]
backend="acp"
command=${JSON.stringify(process.execPath)}
args=${JSON.stringify([resolve('tests/fixtures/acp-session-peer.mjs'), log, variant])}
`,
  );
  const options = { cwd, home, port: 0 };
  const makeAuth = () => ({ Authorization: `Bearer ${createToken(options, 'acp-test', true)}` });
  const auth = makeAuth();
  const other = makeAuth();
  const app = start(options);
  cleanup.push(
    () => rmSync(cwd, { force: true, recursive: true }),
    () => app.close(),
  );
  const messages = () =>
    readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as Call);
  return { app, auth, other, messages, options };
}

test('embedded results remain distinct by task, survive the journal index upgrade, and download exact bytes', async () => {
  const f = fixture('files');
  const session = f.app.store.conversations.selected(f.options.cwd)!;
  const conversation = conversationId(session);
  const other = conversationId(f.app.store.create(f.options.cwd).id);
  const prefix = `/v1/conversations/${conversation}`;
  const files = async (app: ReturnType<typeof start>) => {
    const response = await fetch(app.url + prefix + '?includeAttachmentStatus=true');
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).not.toContain('ö🔊'.repeat(20));
    expect(body).not.toContain('YmxvYg==');
    expect(body).not.toContain('Internal resource');
    expect(body).not.toContain('Prior resource');
    expect(body).not.toContain('file:///agent/docs');
    return (JSON.parse(body) as ConversationView).entries.filter(
      ({ attachments }) => attachments?.length,
    );
  };
  const first = f.app.agents.submit('worker', taskText('blue'), 'blue');
  await waitAgentTask(f.app.store, first.taskId, 'completed');
  const second = f.app.agents.submit('worker', taskText('yellow'), 'yellow', [], {
    resumeTaskId: first.taskId,
  });
  await waitAgentTask(f.app.store, second.taskId, 'completed');
  const calls = f.messages();
  expect(calls.map(({ method }) => method)).toContain('session/load');
  const verify = async (app: ReturnType<typeof start>) => {
    const results = await files(app);
    expect(results.map(({ taskId }) => taskId)).toEqual([first.taskId, second.taskId]);
    const references = [];
    for (const [index, result] of results.entries()) {
      expect(result.toolEvent?.kind).toBe('agent_result');
      const attachments = result.attachments!;
      expect(attachments.map(({ name, availability }) => [name, availability])).toEqual(
        ['image.png', 'Agent audio.wav', 'text', 'blob'].map((name) => [name, 'available']),
      );
      references.push(...attachments.map(({ reference }) => reference));
      const read = async (reference: string) => {
        const reply = await fetch(app.url + reference);
        expect(reply.status).toBe(200);
        expect(reply.headers.get('x-content-type-options')).toBe('nosniff');
        return reply.text();
      };
      const picture = await fetch(app.url + attachments[0]!.reference);
      expect(Buffer.from(await picture.arrayBuffer()).toString('base64')).toBe(png);
      expect(await read(attachments[1]!.reference)).toBe('audio');
      expect(await read(attachments[2]!.reference)).toBe(
        ['blue', 'yellow'][index] + 'ö🔊'.repeat(6500),
      );
      expect(await read(attachments[3]!.reference)).toBe('blob');
      expect(
        (await fetch(app.url + attachments[2]!.reference.replace(conversation, other))).status,
      ).toBe(404);
    }
    expect(new Set(references).size).toBe(8);
    expect(f.messages()).toEqual(calls);
    return references;
  };
  await verify(f.app);
  f.app.close();

  // The recorded frames are unchanged. Copy the relevant rows into an actual
  // version 7 schema so later migrations can rebuild their indexes.
  const path = join(f.options.home, 'state', 'runtime.sqlite');
  const previousPath = `${path}.v7`;
  {
    using previous = createRuntimeDatabase(previousPath, 7);
    previous.query('ATTACH DATABASE ? AS recorded').run(path);
    previous.exec(`
      INSERT INTO sessions SELECT * FROM recorded.sessions;
      INSERT INTO conversations(ordinal,session_id,title,title_open,created_at,activity_at,title_state)
        SELECT ordinal,session_id,title,title_open,created_at,activity_at,title_state
        FROM recorded.conversations;
      INSERT INTO selected_conversations SELECT * FROM recorded.selected_conversations;
      INSERT INTO records(id,session_id,value) SELECT id,session_id,value FROM recorded.records;
      INSERT INTO transcript SELECT * FROM recorded.transcript;
      INSERT INTO acp_output_text SELECT * FROM recorded.acp_output_text;
      INSERT INTO acp_output SELECT * FROM recorded.acp_output;
    `);
  }
  renameSync(previousPath, path);

  const upgraded = start(f.options);
  cleanup.push(() => upgraded.close());
  const references = await verify(upgraded);
  const backups = `${path}.backups`;
  const [backup] = readdirSync(backups).filter((name) => name.endsWith('.sqlite'));
  expect(backup).toBeDefined();
  using saved = new Database(join(backups, backup!), { readonly: true });
  expect(saved.query('PRAGMA user_version').get()).toEqual({ user_version: 7 });
  expect(
    (saved.query('SELECT count(*) AS total FROM acp_output').get() as { total: number }).total,
  ).toBeGreaterThan(0);
  upgraded.close();
  const reopened = start(f.options);
  cleanup.push(() => reopened.close());
  expect(await verify(reopened)).toEqual(references);
  // Delete just one task's stored output. The other task shares the file names
  // and some of the stored chunks, but owns separate result references.
  const taskStore = new Database(path, { create: false });
  try {
    taskStore.exec('PRAGMA foreign_keys=ON');
    expect(
      taskStore
        .query('SELECT id FROM records WHERE id=? AND session_id=?')
        .get(first.taskId, session),
    ).toEqual({ id: first.taskId });
    taskStore.query('DELETE FROM records WHERE id=? AND session_id=?').run(first.taskId, session);
  } finally {
    taskStore.close();
  }
  const remaining = await files(reopened);
  // The stored picture belongs to the conversation entry, the other files to the journal.
  expect(
    remaining.map(({ attachments }) => attachments!.map(({ reference }) => reference)),
  ).toEqual([[references[0]!], references.slice(4)]);
  expect((await fetch(reopened.url + references[2]!)).status).toBe(404);
  expect(await (await fetch(reopened.url + references[6]!)).text()).toBe(
    'yellow' + 'ö🔊'.repeat(6500),
  );
  expect(await (await fetch(reopened.url + references[7]!)).text()).toBe('blob');

  expect(
    (
      await fetch(reopened.url + prefix, {
        method: 'DELETE',
        headers: { 'Idempotency-Key': 'remove-with-results' },
      })
    ).status,
  ).toBe(200);
  expect((await fetch(reopened.url + references[0]!)).status).toBe(404);
  using removed = new Database(path, { readonly: true });
  expect(removed.query('SELECT count(*) AS total FROM acp_result_files').get()).toEqual({
    total: 0,
  });
});

test('stdio negotiates grouped and boolean settings and retains every block and tool update across bounded pages', async () => {
  const { app, messages } = fixture(
    'full',
    `[profile.agents.worker.acpSession]
model="full"
mode="plan"
[profile.agents.worker.acpSession.options]
effort="high"
extra=false
`,
  );
  const task = app.agents.submit('worker', taskText('first'), 'first');
  await waitAgentTask(app.store, task.taskId, 'completed');
  const calls = messages();
  const sessionId = calls[2]!.params.sessionId!;
  expect(calls.slice(2, 6)).toEqual([
    {
      method: 'session/set_config_option',
      params: { sessionId, configId: 'engine', value: 'full' },
    },
    {
      method: 'session/set_config_option',
      params: { sessionId, configId: 'interaction', value: 'plan' },
    },
    {
      method: 'session/set_config_option',
      params: { sessionId, configId: 'effort', value: 'high' },
    },
    {
      method: 'session/set_config_option',
      params: { sessionId, configId: 'extra', type: 'boolean', value: false },
    },
  ]);
  expect(app.agents.result(task.taskId).output).toBe('Neue Antwort 🔊');
  const entries = await readPages(async (offset) => {
    const reply = await app.tools.invoke(
      'status',
      statusArgs(task.taskId, { offset, view: 'acp' }),
    );
    return (JSON.parse(reply.text) as { result: Page }).result;
  });
  const updates = entries
    .filter((entry) => entry.phase === 'turn')
    .flatMap((entry) => (entry.update ? [entry.update] : []));
  const blocks = updates
    .filter((entry) => entry.sessionUpdate === 'agent_message_chunk')
    .map((entry) => entry.content);
  // The journal holds a note in place of the image data.
  expect(blocks.map((block) => block.type)).toEqual([
    'text',
    'text',
    'audio',
    'resource_link',
    'resource',
    'resource',
  ]);
  expect(blocks[4]!.resource.text).toBe('ö🔊'.repeat(6500));
  expect(blocks[5]!.resource.blob).toBe('YmxvYg==');
  const thought = updates.find((entry) => entry.sessionUpdate === 'agent_thought_chunk');
  expect(thought?.content.text).toBe('Internal deliberation');
  const plan = updates.find((entry) => entry.sessionUpdate === 'plan');
  expect(plan?.entries).toHaveLength(40);
  expect(plan?.entries[39]!.content).toBe(`Plan 39 ${'ü'.repeat(250)}`);
  const tools = updates.filter((entry) =>
    ['tool_call', 'tool_call_update'].includes(entry.sessionUpdate),
  );
  expect(tools.map((entry) => entry.sessionUpdate)).toEqual(['tool_call', 'tool_call_update']);
  expect(tools[1]).toMatchObject({
    toolCallId: 'one',
    status: 'completed',
    locations: [{ path: '/agent/example', line: 42 }],
    rawOutput: ['all', 'details'],
    content: [{ type: 'content' }, { type: 'diff' }, { type: 'terminal' }, { type: 'session' }],
  });
});

async function readPages(read: (offset: number) => Promise<Page>) {
  let offset: number | null = 0;
  let output = '';
  let pages = 0;
  while (offset !== null) {
    const page = await read(offset);
    expect(page.view).toBe('acp');
    expect(page.output.length).toBeLessThanOrEqual(16000);
    output += page.output;
    offset = page.nextOffset;
    expect(++pages).toBeLessThan(30);
  }
  expect(pages).toBeGreaterThan(1);
  return output
    .trimEnd()
    .split('\n')
    .map((line) => JSON.parse(line) as Entry);
}

test('external REST and MCP continue only an owned session, preserve history separately, and page results after restart', async () => {
  const f = fixture();
  const response = await jobRequest(f.app, f.auth, 'submit', {
    agent: 'worker',
    prompt: 'first',
    idempotency_key: 'first',
  });
  const first = (await response.json()) as ExternalAgentResult;
  await waitAgentTask(f.app.store, first.taskId, 'completed');
  const firstSession = f.app.store.record(first.taskId)!.sessionId;
  const path = new URL('/v1/conversations', f.app.url);
  const denied = await fetch(path, {
    method: 'POST',
    headers: { ...f.auth, 'Idempotency-Key': 'select-another-conversation' },
  });
  expect(denied.status).toBe(403);
  const created = await fetch(path, {
    method: 'POST',
    headers: { 'Idempotency-Key': 'select-another-conversation' },
  });
  expect(created.status).toBe(200);
  expect(f.app.store.conversations.selected(f.options.cwd)).not.toBe(firstSession);
  const options = {
    agent: 'worker',
    prompt: 'follow-up',
    idempotency_key: 'second',
    resume_task_id: first.taskId,
  };
  expect((await jobRequest(f.app, f.other, 'submit', options)).status).toBe(404);
  expect(
    (
      await rpc(
        f.app.url,
        'tools/call',
        { name: 'agent_submit', arguments: options },
        false,
        f.other,
      )
    ).error,
  ).toMatchObject({ code: -32004 });
  expect((await jobRequest(f.app, f.auth, 'submit', { ...options, agent: 'other' })).status).toBe(
    400,
  );
  expect(f.messages().map((message) => message.method)).toEqual([
    'initialize',
    'session/new',
    'session/prompt',
  ]);
  const secondReply = await jobRequest(f.app, f.auth, 'submit', options);
  expect(secondReply.status).toBe(200);
  const second = (await secondReply.json()) as ExternalAgentResult;
  await waitAgentTask(f.app.store, second.taskId, 'completed');
  expect(f.app.store.record(second.taskId)?.sessionId).toBe(firstSession);
  const calls = f.messages();
  expect(calls.map((item) => item.method)).toEqual([
    'initialize',
    'session/new',
    'session/prompt',
    'initialize',
    'session/load',
    'session/prompt',
  ]);
  expect(calls[4]!.params).toEqual({
    sessionId: calls[2]!.params.sessionId!,
    cwd: f.options.cwd,
    mcpServers: [],
  });
  expect(calls[5]!.params.prompt).toEqual([{ type: 'text', text: 'follow-up' }]);
  expect(f.app.inputs.list()).toEqual([]);
  const secondOutput = await jobRequest(f.app, f.auth, 'result', { task_id: second.taskId });
  expect(await secondOutput.json()).toMatchObject({ output: 'Neue Antwort 🔊' });
  expect(
    (await jobRequest(f.app, f.other, 'result', { task_id: second.taskId, view: 'acp' })).status,
  ).toBe(404);
  f.app.close();
  const restarted = start(f.options);
  cleanup.push(() => restarted.close());
  const result = await readPages(async (offset) => {
    const reply = await rpc(
      restarted.url,
      'tools/call',
      {
        name: 'agent_result',
        arguments: { task_id: second.taskId, view: 'acp', offset, length: 5000 },
      },
      false,
      f.auth,
    );
    expect(reply.error).toBeUndefined();
    return reply.result['structuredContent'] as ExternalAgentResult;
  });
  expect(
    result.filter((entry) => entry.phase === 'history').map((entry) => entry.update!.content.text),
  ).toEqual(['Prior user prompt', 'Prior answer']);
  const updates = result
    .filter((entry) => entry.phase === 'turn')
    .flatMap((entry) => (entry.update ? [entry.update] : []));
  const mode = updates.find((update) => update.sessionUpdate === 'current_mode_update');
  expect(mode?.currentModeId).toBe('ask');
  const answer = updates.find(
    (update) => update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text',
  );
  expect(answer?.content.text).toBe('Neue Antwort 🔊');
  expect(f.messages()).toEqual(calls);
});

function jobRequest(
  app: ReturnType<typeof start>,
  auth: { Authorization: string },
  method: string,
  input: object,
) {
  return fetch(app.url + '/v1/agents/' + method, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
}

test.each(['unsupported', 'expired', 'load-error', 'resume-only', 'dedicated'])(
  'honors advertised ACP session methods (%s)',
  async (variant) => {
    const f = fixture(
      variant,
      variant === 'dedicated'
        ? '[profile.agents.worker.acpSession]\nmodel="full"\nmode="plan"\n'
        : '',
    );
    const first = f.app.agents.submit('worker', taskText('first'), 'first');
    await waitAgentTask(f.app.store, first.taskId, 'completed');
    if (variant === 'dedicated') {
      expect(f.messages().slice(2, 4)).toMatchObject([
        { method: 'session/set_model', params: { modelId: 'full' } },
        { method: 'session/set_mode', params: { modeId: 'plan' } },
      ]);
      return;
    }
    const second = f.app.agents.submit('worker', taskText('second'), 'second', [], {
      resumeTaskId: first.taskId,
    });
    await waitAgentTask(
      f.app.store,
      second.taskId,
      variant === 'resume-only' ? 'completed' : 'failed',
    );
    expect(
      f
        .messages()
        .slice(3)
        .map((message) => message.method),
    ).toEqual(
      variant === 'unsupported'
        ? ['initialize']
        : variant === 'expired' || variant === 'load-error'
          ? ['initialize', 'session/load']
          : ['initialize', 'session/resume', 'session/prompt'],
    );
    if (variant !== 'resume-only')
      expect(f.app.agents.result(second.taskId).rejectionCode).toBe(
        (
          {
            unsupported: 'session_load_unavailable',
            expired: 'session_expired',
            'load-error': 'session_load_failed',
          } as const
        )[variant],
      );
  },
);

test('loss preserves the last observed output and the next explicit turn does not replay the lost prompt', async () => {
  const f = fixture();
  const first = f.app.agents.submit('worker', taskText('lose'), 'first');
  await waitAgentTask(f.app.store, first.taskId, 'unknown');
  expect(f.app.agents.result(first.taskId).output).toBe('Neue Antwort 🔊');
  const next = await f.app.tools.invoke('agent_submit', {
    agent: 'worker',
    prompt: 'recover',
    idempotency_key: 'next',
    resume_task_id: first.taskId,
  });
  const taskId = parseId(
    'task',
    (JSON.parse(next.text) as { result: { taskId: string } }).result.taskId,
  );
  await waitAgentTask(f.app.store, taskId, 'completed');
  expect(
    f
      .messages()
      .filter((message) => message.method === 'session/prompt')
      .map((message) => message.params.prompt![0]!.text),
  ).toEqual(['lose', 'recover']);
});

test.each(['invalid', 'setter-error'] as const)(
  'rejects unusable settings before dispatch (%s)',
  async (variant) => {
    const selection = variant === 'invalid' ? 'unlisted' : 'full';
    const f = fixture(
      variant,
      `[profile.agents.worker.acpSession]
model="${selection}"
`,
    );
    const task = f.app.agents.submit('worker', taskText('should not dispatch'), 'first');
    await waitAgentTask(f.app.store, task.taskId, 'failed');
    expect(f.app.agents.result(task.taskId).rejectionCode).toBe(
      variant === 'invalid' ? 'session_settings_unavailable' : 'session_settings_failed',
    );
    expect(f.messages().some((message) => message.method === 'session/prompt')).toBe(false);
  },
);
