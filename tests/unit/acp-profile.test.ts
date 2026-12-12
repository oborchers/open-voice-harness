import { expect, test } from 'bun:test';
import { effectiveConfig } from '@ovh/core';
import { scriptedAgent, launch } from './agent-helper';

for (const name of [
  'OVH_TOKEN',
  'OVH_SECRETS_PROJECT',
  'ovh_secret',
  'CODEX_CONFIG',
  'codex_config',
  'NOT=A_NAME',
  'WITH SPACE',
]) {
  test(`agent profile rejects reserved or invalid environment name ${name}`, () => {
    expect(() =>
      effectiveConfig(
        [
          {
            name: 'test',
            value: {
              config_version: 1,
              profile: {
                agents: { worker: { backend: 'acp', command: 'test', env_allow: [name] } },
              },
            },
          },
        ],
        false,
      ),
    ).toThrow();
  });
}
test('ACP profiles contain only environment names and cannot claim a stronger effect guarantee', () => {
  const profile = {
    backend: 'acp',
    command: 'test',
    args: ['--acp'],
    env_allow: ['CLAUDE_CONFIG_DIR'],
    effect_guarantee: 'opaque',
  };
  expect(
    effectiveConfig(
      [{ name: 'test', value: { config_version: 1, profile: { agents: { worker: profile } } } }],
      false,
    ).values.profile.agents?.['worker'],
  ).toMatchObject(profile);
  for (const change of [
    { env_allow: { KEY: 'value' } },
    { effect_guarantee: 'observed' },
    { effect_guarantee: 'gated' },
  ]) {
    expect(() =>
      effectiveConfig(
        [
          {
            name: 'test',
            value: {
              config_version: 1,
              profile: { agents: { worker: { ...profile, ...change } } },
            },
          },
        ],
        false,
      ),
    ).toThrow();
  }
});
test('ACP v1 accepts Claude and future Codex versions without a vendor version lock', async () => {
  for (const agentInfo of [
    { name: 'claude-agent-acp', version: '0.117.1' },
    { name: 'codex-acp', version: '2.14.0' },
  ]) {
    const peer = scriptedAgent({ init: { protocolVersion: 1, agentInfo } });
    try {
      await peer.backend.startAgent(launch);
      expect(peer.backend.capabilities).toMatchObject({
        effectGuarantee: 'opaque',
        maxConcurrentTasks: 1,
      });
    } finally {
      peer.backend.close();
    }
  }
});

test('fixed launch defaults reject credentials and reserved names recursively', () => {
  const valid = {
    backend: 'acp',
    harness: 'claude-code',
    harness_model: 'test-model',
    env: { ANTHROPIC_MODEL: 'test-model', CUSTOM_MODE: 'quiet' },
    session_meta: {
      vendor: { options: { enabled: true, count: 2, empty: null, names: ['safe'], emptyText: '' } },
    },
  };
  const parse = (profile: unknown) =>
    effectiveConfig(
      [{ name: 'test', value: { config_version: 1, profile: { agents: { worker: profile } } } }],
      false,
    );
  expect(parse(valid).values.profile.agents?.['worker']).toMatchObject(valid);
  for (const change of [
    { env: { API_KEY: 'value' } },
    { env: { token: 'value' } },
    { env: { OVH_TOKEN: 'value' } },
    { env: { CODEX_CONFIG: 'value' } },
    { env: { CUSTOM_MODE: 'sk-synthetic-only' } },
    { env: { CUSTOM_MODE: 'Bearer synthetic-only' } },
    { env: { CUSTOM_MODE: 'op://test/reference' } },
    { env: { CUSTOM_MODE: '-----BEGIN PRIVATE KEY-----' } },
    { session_meta: { nested: [{ authorization: 'value' }] } },
    { session_meta: { nested: { password: 'value' } } },
    { session_meta: { OVH_SECRETS_ENVIRONMENT: 'value' } },
    { session_meta: { nested: ['sk-synthetic-only'] } },
    { harness_model: '' },
    { harness_model: 'sk-synthetic-only' },
  ])
    expect(() => parse({ ...valid, ...change })).toThrow();
});

test('ACP forwards non-secret session metadata without inventing vendor defaults', async () => {
  const plain = scriptedAgent();
  const metadata = { vendor: { options: { enabled: false, names: [] } } };
  try {
    await plain.backend.startAgent({ ...launch, session_meta: metadata });
    expect(
      plain.channels[0]!.sent.find((value) => value['method'] === 'session/new')?.['params'],
    ).toEqual({ cwd: launch.cwd, mcpServers: [], _meta: metadata });
    await plain.backend.startAgent(launch);
    expect(
      plain.channels[1]!.sent.find((value) => value['method'] === 'session/new')?.['params'],
    ).toEqual({ cwd: launch.cwd, mcpServers: [] });
  } finally {
    plain.backend.close();
  }
});

test('harness model is ACP-only and preserves the existing model configuration object', () => {
  const parse = (agent: unknown) =>
    effectiveConfig(
      [{ name: 'test', value: { config_version: 1, profile: { agents: { worker: agent } } } }],
      false,
    );
  for (const backend of ['external-mcp', 'custom']) {
    expect(() => parse({ backend, harness_model: 'test-model' })).toThrow(
      'harness_model requires an ACP backend',
    );
  }
  expect(
    parse({ backend: 'custom', model: { adapter: 'test-provider', model: 'test-model' } }).values
      .profile.agents?.['worker']?.model,
  ).toEqual({ adapter: 'test-provider', model: 'test-model' });
  for (const harness of ['claude-code', 'codex'])
    expect(
      parse({ backend: 'acp', harness, harness_model: 'test-model' }).values.profile.agents?.[
        'worker'
      ]?.harness_model,
    ).toBe('test-model');
});
