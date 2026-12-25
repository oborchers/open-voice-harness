import { expect, test } from 'bun:test';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  realpathSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startTestRuntime as start } from '../fixtures/runtime';
import type { LiveSocketEvents, ModelStep } from '@ovh/core/contracts';
import { modelPeer } from './model-peer';
import { client } from './live-tool-helper';
import { clientToolAllowed } from '../../packages/server/src/bootstrap/client-policy';
import { effectiveConfig } from '@ovh/core';
import { provider } from './live-tool-helper';

test('client policy grants declared reads and requires an explicit grant for other effects', () => {
  const profile = effectiveConfig([], false).values.profile;
  const tool = {
    name: 'write',
    description: 'Write',
    parameters: { type: 'object' },
    effect: 'write' as const,
  };
  expect(clientToolAllowed(profile, tool)).toBe(false);
  expect(clientToolAllowed(profile, { ...tool, effect: 'unknown' })).toBe(false);
  expect(clientToolAllowed(profile, { ...tool, name: 'arbitrary_read', effect: 'read' })).toBe(
    true,
  );
  profile.tools = { enabled: ['write'] };
  expect(clientToolAllowed(profile, tool)).toBe(true);
  expect(clientToolAllowed(profile, tool, true)).toBe(false);
  const submit = { ...tool, name: 'agent_submit' };
  profile.tools.enabled!.push('agent_submit');
  profile.agents = { worker: { backend: 'builtin' }, other: { backend: 'builtin' } };
  expect(clientToolAllowed(profile, submit)).toBe(false);
  expect(clientToolAllowed(profile, submit, false, { agent: 'worker' })).toBe(false);
  profile.agent_jobs = { agents: ['worker'] };
  expect(clientToolAllowed(profile, submit)).toBe(true);
  expect(clientToolAllowed(profile, submit, false, { agent: 'worker' })).toBe(true);
  expect(clientToolAllowed(profile, submit, false, { agent: 'other' })).toBe(false);
  // No agent has this name, so the call reaches the handler and its error.
  expect(clientToolAllowed(profile, submit, false, { agent: 'team-main' })).toBe(true);
  expect(clientToolAllowed(profile, submit, false, { agent: null })).toBe(false);
});

test('client delegation can finish a model round while a write awaits browser approval', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'ovh-client-approval-'));
  const marker = join(cwd, 'approved.txt');
  const peer = provider();
  const decided = Promise.withResolvers<string>();
  const cleanup: (() => void)[] = [];
  writeFileSync(
    join(cwd, 'config.toml'),
    `config_version=1
[profile]
prompt="Test assistant"
[profile.tools]
enabled=["write"]
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="test-live"
delegation="client"
confirmationTimeoutSeconds=60
[profile.dispatcher]
adapter="openai-compatible"
model="fixture-dispatcher"
base_url="http://127.0.0.1:1/v1"
`,
  );
  const runtime = start(
    { cwd, home: cwd, port: 0 },
    {
      liveSockets: peer.factory,
      dispatcherModel: {
        turn(turn): Promise<ModelStep> {
          const result = turn.exchanges[0]?.results[0];
          if (result) {
            decided.resolve(result.text);
            return Promise.resolve({ text: '', finish: 'stop', toolCalls: [] });
          }
          return Promise.resolve({
            text: '',
            finish: 'tools',
            toolCalls: [{ name: 'write', input: { path: 'approved.txt', text: 'fixture' } }],
          });
        },
      },
    },
  );
  try {
    await client(runtime.url, cleanup);
    peer.receive({
      type: 'session.input_transcript.delta',
      delta: 'Write the file.',
      start_ms: 0,
      end_ms: 200,
    });
    peer.receive({
      type: 'session.delegation.created',
      delegation: { id: 'approval-round', target: 'client' },
      offset_ms: 1000,
    });
    expect(JSON.parse(await decided.promise)).toMatchObject({ status: 'approval_required' });
    expect(existsSync(marker)).toBe(false);
    const { requestId } = runtime.inputs.list()[0]!;
    const finished = Promise.withResolvers<void>();
    const stop = runtime.store.subscribe((event) => {
      if (runtime.store.calls(event.sessionId).some((call) => call.state === 'succeeded')) {
        stop();
        finished.resolve();
      }
    });
    const answer = await fetch(runtime.url + 'v1/requests/answer', {
      method: 'POST',
      headers: { Origin: new URL(runtime.url).origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId, outcome: 'answered', optionId: 'allow' }),
    });
    expect(answer.status).toBe(200);
    await finished.promise;
    expect(readFileSync(marker, 'utf8')).toBe('fixture');
  } finally {
    cleanup.forEach((close) => close());
    runtime.close();
    rmSync(cwd, { force: true, recursive: true });
  }
});
for (const tool of ['read', 'write', 'bash', 'unapproved-agent']) {
  test(`client voice delegates through the journal and ${tool === 'read' ? 'reads' : 'blocks ' + tool}`, async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'ovh-client-dispatch-'));
    const home = join(cwd, 'home');
    mkdirSync(home);
    writeFileSync(join(cwd, 'fixture.txt'), 'synthetic read marker');
    const input =
      tool === 'read'
        ? { path: 'fixture.txt', offset: 0, limit: 100 }
        : tool === 'write'
          ? { path: 'forbidden.txt', text: 'wrong' }
          : { command: 'touch forbidden.txt' };
    const peer = modelPeer('openai-compatible', 'sequence', { name: tool, input });
    writeFileSync(
      join(home, 'config.toml'),
      `config_version=1
[profile]
prompt="Fixture voice"
[profile.tools]
enabled=["agent_list", "agent_submit", "read"]
[profile.agent_jobs]
agents=["worker"]
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model = "test-live"
voice = "nuri"
delegation = "client"
confirmationTimeoutSeconds = 60
[profile.dispatcher]
adapter="openai-compatible"
model="fixture-dispatcher"
base_url="http://127.0.0.1:1/v1"
[profile.agents.worker]
backend="builtin"
[profile.agents.worker.model]
adapter="openai-compatible"
model="fixture-agent"
base_url="${peer.url}"
[profile.agents.other]
backend="builtin"
[profile.agents.other.model]
adapter="openai-compatible"
model="fixture-other"
base_url="${peer.url}"
`,
    );
    let connection!: LiveSocketEvents;
    const sent: { [key: string]: unknown }[] = [];
    const commentary = Promise.withResolvers<void>();
    const cleanup: (() => void)[] = [];
    const runtime = start(
      { cwd, home, port: 0 },
      {
        liveSockets: {
          open(events) {
            connection = events;
            queueMicrotask(() => events.open());
            return {
              close() {},
              send(raw) {
                const event = JSON.parse(raw) as (typeof sent)[number];
                sent.push(event);
                if (event['type'] === 'session.commentary.append') commentary.resolve();
                if (event['type'] === 'session.start')
                  queueMicrotask(() => events.message(JSON.stringify({ type: 'session.started' })));
                return true;
              },
            };
          },
        },
        dispatcherModel: {
          turn(turn): Promise<ModelStep> {
            expect(turn.tools.map((t) => t.name)).not.toContain('write');
            expect(turn.tools.map((t) => t.name)).not.toContain('bash');
            expect(turn.tools.map((t) => t.name)).toContain('agent_submit');
            if (!turn.exchanges.length)
              return Promise.resolve({
                text: '',
                finish: 'tools',
                toolCalls: [{ name: 'agent_list', input: {} }],
              });
            if (turn.exchanges.length > 1)
              return Promise.resolve({ text: 'Task submitted.', finish: 'stop', toolCalls: [] });
            const identity = (JSON.parse(turn.summary!.text) as { identity: string }).identity;
            return Promise.resolve({
              text: '',
              finish: 'tools',
              toolCalls: [
                {
                  name: 'agent_submit',
                  input: {
                    agent: tool === 'unapproved-agent' ? 'other' : 'worker',
                    prompt: 'Read fixture.txt',
                    idempotency_key: identity,
                  },
                },
              ],
            });
          },
        },
      },
    );
    try {
      await client(runtime.url, cleanup);
      expect(sent[0]).toMatchObject({ session: { delegation: { type: 'client' } } });
      expect(JSON.stringify(sent[0])).not.toContain('responses');
      const completed = new Promise<void>((resolve) => {
        const unsubscribe = runtime.store.subscribe(() => {
          if (
            runtime.store
              .records(runtime.store.resume(realpathSync(cwd)).id)
              .some((r) => r.id.startsWith('task_') && ['completed', 'failed'].includes(r.state))
          ) {
            unsubscribe();
            resolve();
          }
        });
      });
      const event = (value: object) => connection.message(JSON.stringify(value));
      event({
        type: 'session.input_transcript.delta',
        delta: 'Ask worker to read fixture.txt.',
        start_ms: 0,
        end_ms: 200,
      });
      event({
        type: 'session.delegation.created',
        delegation: { id: 'real-path', target: 'client' },
        offset_ms: 1000,
      });
      await commentary.promise;
      const session = runtime.store.resume(realpathSync(cwd)).id;
      if (tool === 'unapproved-agent') {
        expect(peer.requests).toHaveLength(0);
        expect(runtime.store.records(session).some((r) => r.id.startsWith('task_'))).toBe(false);
        return;
      }
      await completed;
      const calls = runtime.store.calls(session);
      expect(
        calls.filter((c) => (c.data as { name?: string }).name === 'agent_submit'),
      ).toHaveLength(1);
      expect(
        sent.some(
          (e) => e['type'] === 'session.commentary.append' && e['delegation_id'] === 'real-path',
        ),
      ).toBe(true);
      const catalog = JSON.stringify(peer.requests[0]!.body);
      expect(catalog).not.toContain('"name":"write"');
      expect(catalog).not.toContain('"name":"bash"');
      expect(existsSync(join(cwd, 'forbidden.txt'))).toBe(false);
      expect(readFileSync(join(cwd, 'fixture.txt'), 'utf8')).toBe('synthetic read marker');
      if (tool === 'read') {
        expect(JSON.stringify(peer.requests[1]!.body)).toContain('synthetic read marker');
        expect(
          calls.some(
            (c) => (c.data as { name?: string }).name === 'read' && c.state === 'succeeded',
          ),
        ).toBe(true);
      }
    } finally {
      cleanup.forEach((close) => close());
      runtime.close();
      peer.close();
      rmSync(cwd, { recursive: true, force: true });
    }
  }, 10000);
}
