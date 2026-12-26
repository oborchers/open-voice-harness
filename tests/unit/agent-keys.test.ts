import { expect, test } from 'bun:test';
import { BrowserSessions, effectiveConfig } from '@ovh/core';
import type { OidcConfig, RuntimeConfig, SecretStore } from '@ovh/core/contracts';
import { agentKeyList } from '../../packages/server/src/bootstrap/agent-key-list';
import { agentKeyName, type AgentKeys } from '../../packages/server/src/bootstrap/agent-keys';
import { agentKeyVariables } from '../../packages/server/src/bootstrap/coding-agents';
import { BrowserAuth } from '../../packages/server/src/ingress/browser-auth';
import { secretSettings } from '../../packages/server/src/ingress/secret-settings';
import { agentRedaction } from '../../packages/server/src/platform/agent-redaction';
import { validateSecretName } from '../../packages/server/src/platform/secrets';
import { harness } from './helpers';

test('redaction finds a value however a protocol line spells it', () => {
  const value = 'synthetic/key-"1"';
  const redaction = agentRedaction([value, 'synthetic']);
  expect(redaction.text(`a ${value} b synthetic`)).toBe('a [redacted] b [redacted]');
  const escaped = JSON.stringify({ a: [value], [value]: 1 }).replaceAll('/', '\\/');
  expect(redaction.line(escaped)).toBe('{"a":["[redacted]"],"[redacted]":1}');
  expect(redaction.line('{"n":1.50}')).toBe('{"n":1.50}');
  expect(redaction.line(`not JSON: ${value}`)).toBe('not JSON: [redacted]');
  expect(agentRedaction([]).line(value)).toBe(value);
});

test('a suggestion exists only for agents that a real run proved', () => {
  expect(agentKeyVariables({ command: 'npx', args: ['--yes', 'pi-acp@0.0.36'] })).toEqual([
    'OPENROUTER_API_KEY',
  ]);
  for (const command of ['opencode', 'goose'])
    expect(agentKeyVariables({ command, args: ['acp'] })).toEqual(['OPENROUTER_API_KEY']);
  for (const command of ['hermes', 'claude', 'qwen'])
    expect(agentKeyVariables({ command })).toEqual([]);
});

test('every agent name gives a valid secret name of its own', () => {
  const names = ['pi', 'a/b', 'mein agent ü', 'x'.repeat(300)].map((agent) =>
    agentKeyName('/home', agent, 'OPENROUTER_API_KEY'),
  );
  for (const name of names) validateSecretName(name);
  expect(new Set(names).size).toBe(names.length);
  expect(agentKeyName('/other', 'pi', 'OPENROUTER_API_KEY')).not.toBe(names[0]);
});

function rows(agents: NonNullable<RuntimeConfig['profile']['agents']>, store?: string) {
  const values = new Map<string, string>();
  const backend: SecretStore = {
    get: (name) => Promise.resolve(values.get(name)),
    set: (name, value) => Promise.resolve(void values.set(name, value)),
    remove: (name) => Promise.resolve(void values.delete(name)),
  };
  const keys: AgentKeys = {
    added: () => ({}),
    resolve: () => undefined,
    slot: (agent, variable) => ({
      name: `${agent}/${variable}`,
      store: 'fixture',
      open: () => backend,
    }),
    forget: () => Promise.resolve(),
  };
  const config = effectiveConfig([], false).values;
  const profile = { ...config.profile, agents, ...(store ? { secret_store: store } : {}) };
  return { list: agentKeyList(profile, keys), values };
}

test('only a process agent gets rows, and a free variable needs the operator at the server', () => {
  const { list } = rows({
    pi: { backend: 'acp', command: 'pi-acp' },
    claude: { backend: 'acp', command: 'claude-acp', env_secrets: { A_KEY: 'env:A' } },
    local: { backend: 'builtin' },
  });
  expect([...list.slots.keys()]).toEqual(['agent.pi.OPENROUTER_API_KEY', 'agent.claude.A_KEY']);
  expect(list.uses.get('agent.pi.OPENROUTER_API_KEY')?.optional).toBe(true);
  expect(list.uses.get('agent.claude.A_KEY')?.optional).toBe(false);
  expect(list.naming.custom!('agent.claude.ANTHROPIC_API_KEY')?.localOnly).toBe(true);
  for (const variable of ['agent.local.K', 'agent.claude.ovh_x', 'search.x.K'])
    expect(list.naming.custom!(variable)).toBeUndefined();
});

test('a store that cannot create entries offers only what the profile declares', () => {
  for (const store of ['op', 'env']) {
    const { list } = rows(
      {
        pi: { backend: 'acp', command: 'pi-acp' },
        claude: { backend: 'acp', command: 'claude-acp', env_secrets: { A_KEY: 'env:A' } },
      },
      store,
    );
    expect([...list.slots.keys()]).toEqual(['agent.claude.A_KEY']);
    expect(list.naming.custom).toBeUndefined();
  }
});

test('a signed-in operator from afar changes listed keys and names no new variable', async () => {
  const origin = 'https://ovh.example';
  const h = harness();
  const sessions = new BrowserSessions(h.db, { hash: (text) => text });
  const oidc: OidcConfig = {
    issuer: 'https://identity.example',
    client_id: 'fixture',
    allowed_users: [{ claim: 'sub', value: 'owner' }],
  };
  const auth = new BrowserAuth(
    oidc,
    origin,
    {
      now: () => 0,
      random: () => 'unused',
      after: () => () => {},
      begin: () => Promise.reject(new Error('unused')),
      complete: () => Promise.reject(new Error('unused')),
    },
    sessions,
  );
  sessions.put('session', {
    claim: 'sub',
    value: 'owner',
    context: JSON.stringify([oidc.issuer, oidc.client_id]),
    deadline: 100000,
    expires: 100000,
  });
  const { list, values } = rows({ pi: { backend: 'acp', command: 'pi-acp' } });
  const provider = { name: 'voice', store: 'fixture', open: () => list.slots.get('x')!.open() };
  const route = secretSettings({
    config: { ...effectiveConfig([], false).values, auth: { mode: 'oidc', oidc } },
    origins: new Set([origin]),
    snapshot: () => ({
      slots: new Map([...list.slots, ['provider', provider]]),
      uses: list.uses,
      custom: list.naming.custom!,
    }),
    browserAuth: auth,
    now: () => 0,
    audit: () => {},
  });
  const send = (path: string, method: string, type: string, body: string, signedIn = true) =>
    route(
      new Request(origin + path, {
        method,
        body,
        headers: {
          Host: 'ovh.example',
          Origin: origin,
          'Content-Type': type,
          ...(signedIn ? { Cookie: '__Host-ovh-session=session' } : {}),
        },
      }),
      '203.0.113.7',
    );
  const save = (variable: string, signedIn = true) =>
    send(
      '/settings/secrets',
      'POST',
      'application/x-www-form-urlencoded',
      `reference=agent.pi.${variable}&value=synthetic`,
      signedIn,
    );
  const remove = (reference: string, signedIn = true) =>
    send(
      '/v1/settings/secrets',
      'DELETE',
      'application/json',
      JSON.stringify({ reference }),
      signedIn,
    );
  try {
    expect((await save('OPENROUTER_API_KEY', false))!.status).toBe(401);
    expect((await save('NODE_OPTIONS'))!.status).toBe(403);
    expect(values.size).toBe(0);
    expect((await save('OPENROUTER_API_KEY'))!.status).toBe(200);
    expect(values.get('pi/OPENROUTER_API_KEY')).toBe('synthetic');
    expect((await remove('agent.pi.OPENROUTER_API_KEY', false))!.status).toBe(401);
    // Only the key of an agent can be deleted.
    expect((await remove('provider'))!.status).toBe(400);
    const removed = (await remove('agent.pi.OPENROUTER_API_KEY'))!;
    expect(removed.status).toBe(200);
    expect(await removed.text()).not.toContain('synthetic');
    expect(values.size).toBe(0);
  } finally {
    auth.close();
    h.store.close();
  }
});
