import { afterEach, expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentSettingsTarget, CapabilitySettings } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { cleanup, outcome, workspace } from './mcp-helpers';
import { client, provider } from './live-tool-helper';

const close: (() => unknown)[] = [];
afterEach(() => {
  for (const done of close.splice(0).reverse()) done();
  for (const done of cleanup.splice(0).reverse()) done();
});

const writes = ['write', 'edit', 'bash', 'agent_submit'];

/** A profile that v0.14.0 started with client delegation. It names no Responses model. */
const profile = (lines: string, extra = '') => `[profile]
prompt="Upgrade fixture"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
${lines}
[profile.dispatcher]
adapter="openai-compatible"
model="fixture"
base_url="http://127.0.0.1:1"
${extra}`;

const agents = `
[profile.agent_jobs]
agents=["open","closed"]
[profile.agents.open]
backend="external-mcp"
sessionRef="open-session"
[profile.agents.open.operations]
submit="fixture__submit"
status="fixture__status"
steer="fixture__steer"
[profile.agents.closed]
backend="external-mcp"
sessionRef="closed-session"
[profile.agents.closed.operations]
submit="fixture__submit"
status="fixture__status"
steer="fixture__steer"
[profile.voice_agent_targets]
closed=false
`;

async function upgraded(text: string) {
  const options = workspace(text);
  const peer = provider();
  const app = start(options, {
    liveSockets: peer.factory,
    agents: {
      mcp: {
        invoke: () => Promise.resolve({ state: 'accepted', sessionId: 'open-session' }),
      },
    },
  });
  close.push(() => app.close());
  await client(app.url, close);
  const session = peer.requests.find(({ type }) => type === 'session.start')!['session'] as {
    delegation: { type: string; responses: { model: string; tools?: { name: string }[] } };
  };
  const offered = (session.delegation.responses.tools ?? []).map(({ name }) => name);
  return { app, options, peer, session, offered };
}

test('client delegation lines start with a hint and allow no write that was not listed', async () => {
  const warned: string[] = [];
  const warn = console.warn;
  console.warn = (message: string) => void warned.push(message);
  close.push(() => (console.warn = warn));
  const f = await upgraded(profile('delegation="client"\nconfirmationTimeoutSeconds=60'));
  expect(warned).toContain(
    'Ignoring delegation, confirmationTimeoutSeconds in [profile.live.adapters.gpt-live]. You can delete them.',
  );
  expect(f.session.delegation).toMatchObject({
    type: 'responses',
    responses: { model: 'gpt-6-luna' },
  });
  expect(f.offered).toContain('read');
  expect(f.offered.filter((name) => writes.includes(name))).toEqual([]);
  expect(outcome(await f.app.tools.invoke('bash', { command: 'true' })).status).not.toBe(
    'succeeded',
  );
});

test('a listed write stays on, and clientReadOnly still takes it away', async () => {
  const list = '[profile.tools]\nenabled=["read","write"]';
  const open = await upgraded(profile('delegation="client"', list));
  expect(open.offered).toContain('write');
  expect(open.offered).not.toContain('bash');
  const readOnly = await upgraded(profile('delegation="client"\nclientReadOnly=true', list));
  expect(readOnly.offered).toContain('read');
  expect(readOnly.offered).not.toContain('write');
});

test('switching one tool off in Settings grants nothing that the old mode kept off', async () => {
  const f = await upgraded(profile('delegation="client"'));
  const url = new URL('/v1/settings/capabilities', f.app.url);
  const response = await fetch(url, {
    method: 'PUT',
    headers: { Origin: url.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ tools: { read: false } }),
  });
  expect(response.status).toBe(200);
  const settings = (await response.json()) as CapabilitySettings;
  expect(settings.tools.find(({ name }) => name === 'bash')?.enabled).toBe(false);
  expect(settings.tools.find(({ name }) => name === 'write')?.enabled).toBe(false);
});

test('an agent that voice_agent_targets blocked stays blocked, the others keep working', async () => {
  const list = '[profile.tools]\nenabled=["agent_list","agent_submit","status","answer"]';
  const f = await upgraded(profile('delegation="client"', list + agents));
  const settings = (await (
    await fetch(new URL('/v1/settings/capabilities', f.app.url))
  ).json()) as CapabilitySettings;
  const voice = (name: string) =>
    settings.agentTargets?.find((target: AgentSettingsTarget) => target.name === name)?.voice;
  expect(voice('open')).toBe('allowed');
  expect(voice('closed')).toBe('disabled');
  const submit = (agent: string) =>
    f.app.tools.invoke('agent_submit', {
      agent,
      prompt: 'Report',
      idempotency_key: agent,
    });
  expect(outcome(await submit('closed')).status).not.toBe('succeeded');
  expect((await f.app.agents.tasks()).tasks).toEqual([]);
  expect(outcome(await submit('open')).status).toBe('succeeded');
  expect((await f.app.agents.tasks()).tasks).toMatchObject([{ agent: 'open' }]);
});

test('the lines limit nothing without client delegation, and conversations stay', async () => {
  const plain = 'responsesModel="test-backend"';
  const f = await upgraded(profile(plain));
  const before = f.app.store.events(0)[0]!.sessionId;
  f.app.close();
  writeFileSync(
    join(f.options.home, 'config.toml'),
    `config_version=1\n` +
      profile(
        plain + '\ndelegation="responses"\nclientReadOnly=true',
        '[profile.voice_agent_targets]\ngone=false',
      ),
  );
  const next = start(f.options, { liveSockets: provider().factory });
  close.push(() => next.close());
  expect(next.store.session(before).id).toBe(before);
  expect(next.config.values.profile.tools?.enabled).toBeUndefined();
  expect(next.config.values.profile.voice_agent_targets).toBeUndefined();
});
