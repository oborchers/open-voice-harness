import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startTestRuntime as start } from '../fixtures/runtime';
import { parseId } from '@ovh/core/contracts';
import type { AgentAcceptance, JsonValue } from '@ovh/core/contracts';

for (const mode of ['valid', 'invalid', 'silent'] as const) {
  test(`agent tool dispatch exposes starting and ${mode} session/new yields honest state and German failure delivery`, async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'ovh-start-confirm-'));
    const home = join(cwd, 'home');
    mkdirSync(home);
    writeFileSync(
      join(home, 'config.toml'),
      `config_version=1
[profile.strings]
agent_start_failed="Der Start konnte nicht bestätigt werden."
[profile.agents.worker]
backend="acp"
command="scripted-acp"
startTimeoutMs=100
`,
    );
    const sent: { method?: string; params?: { sessionId?: string } }[] = [];
    const runtime = start(
      { cwd, home, port: 0 },
      {
        agents: {
          processes: {
            open: (_launch, events) =>
              Promise.resolve({
                close: () => {},
                send: (line) => {
                  const call = JSON.parse(line) as {
                    id: JsonValue;
                    method?: string;
                    params?: { sessionId?: string };
                  };
                  sent.push(call);
                  if (call.method === 'initialize')
                    queueMicrotask(() =>
                      events.line(JSON.stringify({ id: call.id, result: { protocolVersion: 1 } })),
                    );
                  if (call.method === 'session/new' && mode !== 'silent')
                    queueMicrotask(() =>
                      events.line(
                        JSON.stringify({
                          id: call.id,
                          result: { sessionId: mode === 'valid' ? 'real-session' : ' ' },
                        }),
                      ),
                    );
                },
              }),
          },
        },
      },
    );
    const finished = new Promise<void>((resolve) => {
      runtime.store.subscribe((event) => {
        if (
          event.type === 'record.changed' &&
          (event.data as { id?: string }).id?.startsWith('task_') &&
          ['running', 'failed', 'unknown'].includes((event.data as { state?: string }).state ?? '')
        )
          resolve();
      });
    });
    try {
      const output = JSON.parse(
        (
          await runtime.tools.invoke('agent_submit', {
            agent: 'worker',
            prompt: 'Run tests',
            idempotency_key: 'one',
          })
        ).text,
      ) as { status: string; result: AgentAcceptance };
      expect(output).toMatchObject({
        status: 'succeeded',
        result: { state: 'accepted', startState: 'starting' },
      });
      await finished;
      const taskId = parseId('task', output.result.taskId);
      expect((await runtime.agents.status(taskId)).state).toBe(
        mode === 'valid' ? 'running' : 'failed',
      );
      const item = runtime.attention.take('pause');
      if (mode === 'valid') {
        expect(sent.find((call) => call.method === 'session/prompt')?.params?.sessionId).toBe(
          'real-session',
        );
        expect(item).toBeUndefined();
      } else {
        expect(sent.some((call) => call.method === 'session/prompt')).toBe(false);
        expect(item?.mode).toBe('spoken');
        expect(item?.envelope.text).toContain('Der Start konnte nicht bestätigt werden.');
        expect(
          runtime.store
            .records(runtime.store.resume(cwd).id)
            .filter((record) => record.id.startsWith('att_'))
            .every((record) => record.state !== 'accepted'),
        ).toBe(true);
      }
    } finally {
      runtime.close();
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}
