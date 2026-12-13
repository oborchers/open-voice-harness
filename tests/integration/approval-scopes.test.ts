import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { taskText } from '@ovh/core';
import { waitAgentTask } from './agent-wait';
import { approvalTarget } from '../../packages/server/src/platform/approval-target';
import { startTestRuntime as start } from '../fixtures/runtime';
import { parseId } from '@ovh/core/contracts';
import type { PendingInput, RequestAnswer } from '@ovh/core/contracts';

// Real bootstrap, HTTP route and voice-tool dispatch, without a model or paid service.
test('HTTP and voice-tool scopes share runtime grants, but a resumed server never restores them', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-scopes-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  const options = { cwd, home, port: 0 };
  let runtime = start(options);
  const sessionId = runtime.store.resume(cwd).id;
  let next = 0;
  const answers: RequestAnswer[] = [];
  const add = (target = 'bun test') => {
    const input: PendingInput = {
      requestId: parseId('req', 'req_' + String(++next).padStart(26, '0')),
      source: 'worker',
      kind: 'permission',
      correlationId: String(next),
      question: 'Run tests?',
      details: { command: `${target} file-${next}` },
      approval: { action: 'execute', target, context: cwd },
      options: [{ id: 'once', kind: 'allow_once', label: 'Once' }],
    };
    runtime.inputs.add(input, (answer) => {
      answers.push(answer);
      return Promise.resolve();
    });
    return input;
  };
  const answerHttp = (input: PendingInput, scope: string) =>
    fetch(runtime.url + 'v1/requests/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: input.requestId,
        outcome: 'answered',
        optionId: 'once',
        scope,
      }),
    });
  try {
    const first = add();
    const invalid = await answerHttp(first, 'forever');
    expect(invalid.status).toBe(400);
    const approved = await answerHttp(first, 'session');
    expect(approved.status).toBe(200);
    expect(await approved.json()).toMatchObject({ scope: 'session' });
    add();
    await Promise.resolve();
    expect(runtime.inputs.list()).toEqual([]);
    expect(answers).toHaveLength(2);
    const other = add('git status');
    const voice = await runtime.tools.invoke('request_answer', {
      request_id: other.requestId,
      outcome: 'answered',
      option_id: 'once',
      scope: 'session',
      text: null,
      content_json: null,
    });
    expect(JSON.parse(voice.text)).toMatchObject({
      status: 'succeeded',
      result: { scope: 'session' },
    });
    add('git status');
    await Promise.resolve();
    expect(runtime.inputs.list()).toEqual([]);
    runtime.close();
    runtime = start(options);
    expect(runtime.store.resume(cwd).id).toBe(sessionId);
    add();
    add('git status');
    expect(runtime.inputs.list()).toHaveLength(2);
  } finally {
    runtime.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('real ACP pool uses the profile extension and repeats only single-use answers', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-scopes-peer-'));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1
[profile]
approval_programs=["custom"]
[profile.agents.worker]
backend="acp"
command=${JSON.stringify(process.execPath)}
args=[${JSON.stringify(resolve('tests/fixtures/approval-peer.ts'))}, "custom"]
`,
  );
  const runtime = start({ cwd, home, port: 0 });
  try {
    let requested!: () => void;
    const request = new Promise<void>((done) => {
      requested = done;
    });
    runtime.attention.subscribe(() => {
      if (runtime.inputs.list().length) requested();
    });
    const accepted = runtime.agents.submit('worker', taskText('Test'), 'one');
    await request;
    const first = runtime.inputs.list()[0]!;
    expect(first.approval).toMatchObject({ action: 'execute', target: 'custom test' });
    const complete = waitAgentTask(runtime.store, accepted.taskId, 'completed');
    const response = await fetch(runtime.url + 'v1/requests/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        requestId: first.requestId,
        outcome: 'answered',
        optionId: 'always',
        scope: 'task',
      }),
    });
    expect(response.status).toBe(200);
    await complete;
    expect(runtime.inputs.list()).toEqual([]);
    expect(JSON.parse(runtime.agents.result(accepted.taskId).output)).toEqual([
      { outcome: { outcome: 'selected', optionId: 'once' } },
      { outcome: { outcome: 'selected', optionId: 'once' } },
    ]);
  } finally {
    runtime.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('file scopes resolve symlinks and missing descendants against the real working folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'ovh-scopes-path-'));
  const cwd = join(root, 'work'),
    outside = join(root, 'outside');
  mkdirSync(cwd);
  mkdirSync(outside);
  mkdirSync(join(outside, 'sub'));
  writeFileSync(join(outside, 'secret'), 'outside');
  mkdirSync(join(cwd, 'inside'));
  symlinkSync(outside, join(cwd, 'escape'));
  symlinkSync(join(outside, 'sub'), join(cwd, 'up'));
  symlinkSync(join(cwd, 'inside'), join(cwd, 'safe'));
  symlinkSync(join(outside, 'missing'), join(cwd, 'broken'));
  symlinkSync(cwd, join(cwd, 'self'));
  const target = (path: string) => approvalTarget({ kind: 'edit', rawInput: { path } }, cwd);
  try {
    expect(target('escape/secret')).toBeUndefined();
    expect(target('escape/new/deep/file')).toBeUndefined();
    expect(target('up/../secret')).toBeUndefined();
    expect(target('broken/new-file')).toBeUndefined();
    expect(target('self')).toBeUndefined();
    expect(target('safe/new-file')?.target).toBe(join(realpathSync(cwd), 'inside/new-file'));
    expect(target('new/deep/file')?.target).toBe(join(realpathSync(cwd), 'new/deep/file'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
