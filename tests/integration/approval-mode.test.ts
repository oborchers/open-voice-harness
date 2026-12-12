import { expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { taskText } from '@ovh/core';
import { start, createToken } from '@ovh/server';
import { parseId } from '@ovh/core/contracts';
import type { PendingInput, RequestAnswer } from '@ovh/core/contracts';
import { waitAgentTask } from './agent-wait';

function setup(config = '', hook = '') {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-approval-mode-')));
  const home = join(cwd, 'home');
  mkdirSync(home);
  writeFileSync(join(home, 'config.toml'), 'config_version=1\n' + config);
  if (hook)
    writeFileSync(
      join(home, 'hooks.toml'),
      `config_version=1\n[[pre_tool]]\ncommand=${JSON.stringify(process.execPath)}\nargs=${JSON.stringify(['-e', hook])}\n`,
    );
  const options = { cwd, home, port: 0 };
  const token = config.includes('mode="token"') ? createToken(options, 'fixture') : '';
  let runtime = start(options);
  const request = (mode?: unknown, headers: HeadersInit = {}) =>
    fetch(runtime.url + 'v1/settings/approvals', {
      method: mode === undefined ? 'GET' : 'PUT',
      headers: {
        Origin: new URL(runtime.url).origin,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      ...(mode === undefined ? {} : { body: JSON.stringify(mode) }),
    });
  return {
    cwd,
    token,
    request,
    get runtime() {
      return runtime;
    },
    restart() {
      runtime.close();
      runtime = start(options);
    },
    close() {
      runtime.close();
      rmSync(cwd, { force: true, recursive: true });
    },
  };
}

test('REST mode survives restart, rejects invalid and foreign requests, and publishes SSE for both conversations', async () => {
  const s = setup();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    expect(await (await s.request()).json()).toEqual({ mode: 'ask' });
    for (const bad of [{ mode: 'unsafe' }, { mode: 'auto', extra: true }, {}])
      expect((await s.request(bad)).status).toBe(400);
    expect((await s.request({ mode: 'auto' }, { Origin: 'https://foreign.example' })).status).toBe(
      403,
    );
    expect((await s.request({ mode: 'auto' }, { Forwarded: 'for=127.0.0.1' })).status).toBe(403);
    const first = s.runtime.store.resume(s.cwd).id;
    await fetch(s.runtime.url + 'v1/conversations', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'second' },
    });
    const second = s.runtime.store.conversations.selected(s.cwd)!;
    expect(second).not.toBe(first);
    const cursor = s.runtime.store.watermark();
    const events = await fetch(s.runtime.url + `v1/events?after=${cursor}`);
    reader = events.body!.getReader();
    await reader.read();
    expect(await (await s.request({ mode: 'auto' })).json()).toEqual({ mode: 'auto' });
    const event = new TextDecoder().decode((await reader.read()).value);
    expect(event).toContain('event: approvals.mode_changed');
    const changes = s.runtime.store
      .events(cursor)
      .filter((value) => value.type === 'approvals.mode_changed');
    expect(changes.map((value) => value.sessionId).sort()).toEqual([first, second].sort());
    expect(changes[0]?.data).toEqual({ mode: 'auto', previous: 'ask', folder: s.cwd });
    await reader.cancel();
    reader = undefined;
    s.restart();
    expect(await (await s.request()).json()).toEqual({ mode: 'auto' });
    expect(await (await s.request({ mode: 'ask' })).json()).toEqual({ mode: 'ask' });
  } finally {
    await reader?.cancel();
    s.close();
  }
});

test('profile auto is the initial mode and bearer authentication protects reads and writes', async () => {
  const s = setup('[auth]\nmode="token"\n[profile.approvals]\nmode="auto"\n');
  try {
    expect((await fetch(s.runtime.url + 'v1/settings/approvals')).status).toBe(401);
    expect(
      (
        await fetch(s.runtime.url + 'v1/settings/approvals', {
          method: 'PUT',
          body: '{"mode":"ask"}',
        })
      ).status,
    ).toBe(401);
    expect(await (await s.request()).json()).toEqual({ mode: 'auto' });
    expect((await s.request({ mode: 'auto' })).status).toBe(403);
    await s.request({ mode: 'ask' });
    const prepared = await s.runtime.tools.invoke('approval_mode', { mode: 'auto' });
    const question = (JSON.parse(prepared.text) as { result: { request: PendingInput } }).result
      .request;
    const denied = await fetch(s.runtime.url + 'v1/requests/answer', {
      method: 'POST',
      headers: { Origin: new URL(s.runtime.url).origin, Authorization: `Bearer ${s.token}` },
      body: JSON.stringify({
        requestId: question.requestId,
        outcome: 'answered',
        optionId: 'confirm-auto',
      }),
    });
    expect(denied.status).toBe(403);
    s.restart();
    expect(await (await s.request()).json()).toEqual({ mode: 'ask' });
  } finally {
    s.close();
  }
});

for (const harness of ['claude-code', 'codex']) {
  for (const denied of [false, true]) {
    test(`${harness}: real ACP permissions are single-use, silent and auditable, hook denial wins (${denied})`, async () => {
      const config = `[profile.approvals]\nmode="auto"\n[profile.agents.worker]\nbackend="acp"\nharness="${harness}"\ncommand=${JSON.stringify(process.execPath)}\nargs=[${JSON.stringify(resolve('tests/fixtures/approval-peer.ts'))}]\n`;
      const s = setup(
        config,
        denied
          ? 'const v=JSON.parse(await Bun.stdin.text());if(v.source.startsWith("agent:")) { console.log(JSON.stringify({reason:"Policy denied"}));process.exit(1); }'
          : '',
      );
      try {
        const task = s.runtime.agents.submit('worker', taskText('Test'), 'auto');
        await waitAgentTask(s.runtime.store, task.taskId, 'completed');
        const output = JSON.parse(s.runtime.agents.result(task.taskId).output) as unknown[];
        expect(output).toEqual(
          Array.from({ length: 2 }, () =>
            denied
              ? { outcome: { outcome: 'cancelled' } }
              : { outcome: { outcome: 'selected', optionId: 'once' } },
          ),
        );
        const sessionId = s.runtime.store.resume(s.cwd).id;
        const journal = s.runtime.store
          .events(0)
          .filter((value) => value.type === 'request.auto_allowed');
        expect(journal).toHaveLength(denied ? 0 : 2);
        const entries = s.runtime.store.conversations
          .history(sessionId)
          .filter((entry) => entry.kind === 'input_request');
        expect(entries).toHaveLength(denied ? 0 : 2);
        for (const entry of entries) expect(entry.text).toContain('Automatically allowed');
        expect(s.runtime.inputs.list()).toEqual([]);
        if (denied)
          expect(
            s.runtime.store.events(0).filter((event) => event.type === 'request.denied'),
          ).toHaveLength(2);
      } finally {
        s.close();
      }
    });
  }
}

test('voice tools share the REST mode and pending requests in retained background conversations', async () => {
  const s = setup();
  try {
    const answers: RequestAnswer[] = [];
    const input: PendingInput = {
      requestId: parseId('req', 'req_' + '1'.repeat(26)),
      source: 'fixture',
      correlationId: 'original',
      kind: 'permission',
      question: 'Run?',
      options: [{ id: 'once', kind: 'allow_once', label: 'Once' }],
      details: {},
    };
    s.runtime.inputs.add(
      input,
      (answer) => {
        answers.push(answer);
        return Promise.resolve();
      },
      true,
    );
    const prepared = await s.runtime.tools.invoke('approval_mode', { mode: 'auto' });
    const question = (JSON.parse(prepared.text) as { result: { request: PendingInput } }).result
      .request;
    expect(question.question).toContain('Do you explicitly agree?');
    expect(await (await s.request()).json()).toEqual({ mode: 'ask' });
    const attempt = await s.runtime.tools.invoke('request_answer', {
      request_id: question.requestId,
      outcome: 'answered',
      option_id: 'confirm-auto',
      scope: null,
      text: null,
      content_json: null,
    });
    expect((JSON.parse(attempt.text) as { status: string }).status).toBe('failed');
    const direct = await fetch(s.runtime.url + 'v1/requests/answer', {
      method: 'POST',
      body: JSON.stringify({
        requestId: question.requestId,
        outcome: 'answered',
        optionId: 'confirm-auto',
      }),
    });
    expect(direct.status).toBe(403);
    expect(
      (
        await fetch(s.runtime.url + 'v1/settings/approvals', {
          method: 'PUT',
          body: JSON.stringify({ mode: 'auto' }),
        })
      ).status,
    ).toBe(403);
    const sessionId = s.runtime.store.conversations.selected(s.cwd)!;
    s.runtime.store.transcript(sessionId, {
      role: 'assistant',
      text: question.question,
      origin: 'voice',
      hearing: 'uncertain',
    });
    s.runtime.store.transcript(sessionId, {
      role: 'user',
      text: 'Yes, enable automatic approval.',
      origin: 'voice',
      hearing: 'received',
    });
    const confirmed = await s.runtime.tools.invoke('request_answer', {
      request_id: question.requestId,
      outcome: 'answered',
      option_id: 'confirm-auto',
      scope: null,
      text: null,
      content_json: null,
    });
    expect((JSON.parse(confirmed.text) as { status: string }).status).toBe('succeeded');
    expect(await (await s.request()).json()).toEqual({ mode: 'auto' });
    expect(answers).toHaveLength(1);
    await s.runtime.tools.invoke('approval_mode', { mode: 'ask' });
    const background = s.runtime.inputs;
    background.add(
      { ...input, requestId: parseId('req', 'req_' + '2'.repeat(26)) },
      (answer) => {
        answers.push(answer);
        return Promise.resolve();
      },
      true,
    );
    await fetch(s.runtime.url + 'v1/conversations', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'another' },
    });
    expect(s.runtime.inputs).not.toBe(background);
    await s.request({ mode: 'auto' });
    expect(background.list()).toEqual([]);
    expect(answers).toHaveLength(2);
  } finally {
    s.close();
  }
});
