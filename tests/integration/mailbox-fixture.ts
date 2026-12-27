import { expect } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createToken, start } from '@ovh/server';
import { taskText } from '@ovh/core';
import type { TaskId } from '@ovh/core/contracts';

const cleanup: (() => void)[] = [];
/** Closes what the fixtures of a test opened. */
export const closeFixtures = () =>
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close());

interface Options {
  agent?: string;
  idle?: boolean;
}
function config({ agent = '', idle = false }: Options, desk = true, sender = 'desk') {
  return `config_version=1
[auth]
mode="none"
[profile.live]
adapter="fake"
[profile.agent_jobs]
agents=${desk ? '["desk"]' : '[]'}
require_idle_voice=${idle}
[profile.strings]
agent_waits_for_session="Waits for a session."
agent_not_taken="Nothing was started."
agent_silent="{agent} has been silent."
${
  desk
    ? `[profile.agents.desk]
backend="pull"
sender="${sender}"
${agent}`
    : ''
}
`;
}
export function mailboxFixture(settings: Options = {}) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-mailbox-'))),
    home = join(cwd, 'home');
  mkdirSync(home);
  const configure = (desk = true, sender?: string) =>
    writeFileSync(join(home, 'config.toml'), config(settings, desk, sender));
  configure();
  cleanup.push(() => rmSync(cwd, { force: true, recursive: true }));
  const options = { cwd, home, port: 0 };
  const bearer = (sender: string, submit = false) => ({
    Authorization: `Bearer ${createToken(options, sender, submit)}`,
  });
  const desk = bearer('desk');
  const other = bearer('codex', true);
  let app = start(options);
  cleanup.push(() => app.close());
  const post = async (path: string, body: object, headers: Record<string, string> = desk) => {
    const response = await fetch(app.url + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  const take = async (holder: string, headers = desk) => {
    const reply = await post('v1/agents/take', { holder }, headers);
    expect(reply.status).toBe(200);
    return reply.body['task'] as { task_id: TaskId; prompt: string } | null;
  };
  const report = (task_id: string, holder: string, text: string, outcome = 'completed') =>
    post('v1/agents/report', { task_id, holder, outcome, text });
  const busy = async () => {
    const response = await fetch(app.url + 'v1/settings/capabilities');
    return ((await response.json()) as { busy?: string }).busy;
  };
  const conversation = async (key: string) => {
    const response = await fetch(app.url + 'v1/conversations', {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
    });
    expect(response.status).toBe(200);
    return app.store.conversations.selected(cwd)!;
  };
  return {
    get app() {
      return app;
    },
    restart(between: () => void = () => {}) {
      app.close();
      between();
      app = start(options);
    },
    cwd,
    options,
    configure,
    bearer,
    desk,
    other,
    post,
    take,
    report,
    busy,
    conversation,
    submit: (prompt: string) => app.agents.submit('desk', taskText(prompt), prompt).taskId,
    task: (id: TaskId) => app.store.record(id) as { state: string; data: Record<string, unknown> },
  };
}

