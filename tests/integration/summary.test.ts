import { digest } from '../../packages/server/src/platform/runtime';
import { start } from '@ovh/server';
import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '@ovh/core';
import { openDatabase } from '../../packages/server/src/platform/database';
import { virtualTime } from '../unit/time';

test('summary, journal cursor and worst-case reservation survive SQLite reopen', () => {
  const folder = mkdtempSync(join(tmpdir(), 'ovh-summary-'));
  const path = join(folder, 'state.sqlite');
  const time = virtualTime();
  const ids = { next: () => 'ses_00000000000000000000000001' };
  try {
    let store = new Store(openDatabase(path), time.clock, ids, { digest });
    const id = store.resume('/test').id;
    store.conversation.append(id, 'user', 'Early decision');
    const entry = store.conversation.pending(id)[0]!;
    store.conversation.save(id, entry.sequence, {
      conversation: 'Early decision',
      important: 'Who owns it?',
    });
    store.conversation.append(id, 'assistant', 'Unconfirmed output');
    expect(store.conversation.reserve(0.01, 0.01)).toBeDefined();
    store.close();
    store = new Store(openDatabase(path), time.clock, ids, { digest });
    expect(store.conversation.read(id).summary?.conversation).toContain('Early decision');
    expect(store.conversation.pending(id)).toMatchObject([
      { role: 'assistant', text: 'Unconfirmed output' },
    ]);
    expect(store.conversation.pending(id)[0]!.sequence).toBeGreaterThan(entry.sequence);
    expect(store.conversation.reserve(0.001, 0.01)).toBeUndefined();
    time.advance(3600000);
    expect(store.conversation.reserve(0.01, 0.01)).toBeDefined();
    store.close();
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('an old summary profile stops the start before any state and names the lines', () => {
  const folder = mkdtempSync(join(tmpdir(), 'ovh-summary-config-'));
  const home = join(folder, 'home');
  mkdirSync(home);
  let runtime: ReturnType<typeof start> | undefined;
  try {
    writeFileSync(
      join(home, 'config.toml'),
      'config_version=1\n[profile]\nconversation_title_model="off"\n[profile.summary]\nadapter="responses"\nmodel="gpt-6-luna"\n',
    );
    expect(() => {
      runtime = start({ cwd: folder, home, port: 0 });
    }).toThrow(
      'Remove from [profile.summary]: adapter, model. Replace conversation_title_model = "off" with conversation_titles = false.',
    );
    expect(existsSync(join(home, 'state/runtime.sqlite'))).toBe(false);
  } finally {
    runtime?.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

/** The profile `ovh setup` wrote in v0.14.0, with the adapter settings of each provider. */
const setupProfile = (adapter: string, settings: string) => `config_version = 1
[profile]
prompt = "Have a natural conversation. Reply in the language the user speaks. Answer the user directly, and stay quiet when no one is speaking."
mcp_servers = []
[profile.live]
adapter = "${adapter}"
[profile.live.adapters.${adapter}]
${settings}
[profile.live.adapters.${adapter}.secrets]
api_key = "env:OVH_SETUP_FIXTURE_KEY"
[profile.tools]
enabled = ["skills_list", "skill_load"]
search_backend = "disabled"
[profile.summary]
adapter = "none"
`;
const geminiRemoved = 'transport = "websocket"\ninterruptionSource = "provider"';
const geminiKept =
  'model = "gemini-live-1"\nvoice = "Kore"\nstartSensitivity = "low"\nendSensitivity = "high"\nprefixPaddingMs = 100\nsilenceDurationMs = 300';

test.each([
  ['gpt-live', 'model = "gpt-live-1.2"\nresponsesModel = "gpt-6-luna"'],
  ['gemini-live', `${geminiRemoved}\n${geminiKept}`],
])(
  'the %s profile that ovh setup wrote in v0.14.0 starts with summaries off',
  (adapter, settings) => {
    const folder = mkdtempSync(join(tmpdir(), 'ovh-setup-profile-'));
    mkdirSync(join(folder, 'profiles/default'), { recursive: true });
    writeFileSync(join(folder, 'profiles/default/profile.toml'), setupProfile(adapter, settings));
    const runtime = start({ cwd: folder, home: folder, port: 0 });
    try {
      const { profile } = runtime.config.values;
      expect(profile.summary).toEqual({ enabled: false });
      expect(profile.conversation_titles).toBeUndefined();
    } finally {
      runtime.close();
      rmSync(folder, { recursive: true, force: true });
    }
  },
);

test('a v0.14.0 Gemini setup starts with what the web settings saved and names the old lines', () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-setup-gemini-')));
  const saved = digest.hash(JSON.stringify([folder, 'default']));
  mkdirSync(join(folder, 'profiles/default'), { recursive: true });
  mkdirSync(join(folder, 'state/settings'), { recursive: true });
  writeFileSync(
    join(folder, 'profiles/default/profile.toml'),
    setupProfile('gemini-live', `${geminiRemoved}\n${geminiKept}`),
  );
  // Settings, Agents wrote this layer, and Settings, Voice wrote the saved block.
  writeFileSync(
    join(folder, 'profiles/default/unlock.toml'),
    `config_version = 1
[profile.tools]
enabled = ["skills_list", "skill_load", "agent_submit", "status", "answer"]
[profile.agents.claude]
backend = "acp"
harness = "claude-code"
command = "npx"
args = ["--yes", "@agentclientprotocol/claude-agent-acp@0.117.1"]
env_allow = []
effect_guarantee = "opaque"
startTimeoutMs = 120000
`,
  );
  writeFileSync(
    join(folder, `state/settings/${saved}.toml`),
    '[live.adapters.gemini-live]\nconfigVersion = 1\n[live.adapters.gemini-live.values]\nvoice = "Puck"\n',
  );
  const log = spyOn(console, 'warn').mockImplementation(() => {});
  let runtime: ReturnType<typeof start> | undefined;
  try {
    runtime = start({ cwd: folder, home: folder, port: 0 });
    const block = runtime.config.values.profile.live.adapters?.['gemini-live'];
    expect(block).toMatchObject({ voice: 'Puck' });
    expect(block).not.toHaveProperty('transport');
    expect(block).not.toHaveProperty('interruptionSource');
    expect(log.mock.calls).toEqual([
      [
        'Ignoring transport = "websocket", interruptionSource = "provider" in [profile.live.adapters.gemini-live]. You can delete them.',
      ],
    ]);
  } finally {
    runtime?.close();
    log.mockRestore();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('summaries use the voice key and typed replies keep the dispatcher key', async () => {
  const { effectiveConfig } = await import('@ovh/core');
  const { conversationSummary } = await import('../../packages/server/src/bootstrap/summary');
  const { backgroundKey } = await import('../../packages/server/src/bootstrap/background-roles');
  const { requireTextModel, typedModelRoute } =
    await import('../../packages/server/src/bootstrap/typed-model');
  const { secretStore } = await import('../../packages/server/src/platform/secrets');
  const { harness } = await import('../unit/helpers');
  const { modelTurn } = await import('../model-turn');
  const folder = mkdtempSync(join(tmpdir(), 'ovh-summary-credentials-'));
  const store = secretStore('file', { home: folder });
  await store.set('voice', 'fixture-voice-only');
  await store.set('text', 'fixture-text-only');
  const sent: { url: string; key: string }[] = [];
  let requested = () => {};
  const http = (url: unknown, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    sent.push({
      url: String(url),
      key: headers.get('x-goog-api-key') ?? headers.get('authorization') ?? '',
    });
    requested();
    return Promise.resolve(Response.json({ error: { message: 'no' } }, { status: 401 }));
  };
  try {
    for (const [adapter, host, key] of [
      ['gpt-live', 'api.openai.com', 'Bearer fixture-voice-only'],
      ['gemini-live', 'generativelanguage.googleapis.com', 'fixture-voice-only'],
    ] as const) {
      const h = harness();
      const id = h.store.create('/test').id;
      const profile = {
        ...effectiveConfig([], false).values.profile,
        live: { adapter, adapters: { [adapter]: { secrets: { api_key: 'secret:voice' } } } },
        secret_store: 'file',
        dispatcher: { adapter: 'openai', model: 'test', api_key: 'secret:text' },
        summary: { debounceSeconds: 1 },
      };
      const called = new Promise<void>((resolve) => {
        requested = resolve;
      });
      const worker = conversationSummary(h.store, id, profile, {
        key: backgroundKey(profile, { home: folder }),
        http,
      })!;
      try {
        worker.transcript('user', 'A decision.');
        worker.start();
        await Promise.race([
          called,
          Bun.sleep(3000).then(() => {
            throw new Error('Missing summary request');
          }),
        ]);
        expect(sent.at(-1)!.url).toContain(host);
        expect(sent.at(-1)!.key).toBe(key);
        await requireTextModel(typedModelRoute(profile, undefined, { home: folder }, http))
          .turn(modelTurn(), new AbortController().signal)
          .catch(() => {});
        expect(sent.at(-1)!.key).toBe('Bearer fixture-text-only');
      } finally {
        worker.close();
        h.store.close();
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a summary response that cannot be applied still records the measured usage', async () => {
  const { conversationSummary } = await import('../../packages/server/src/bootstrap/summary');
  const { effectiveConfig, usageReport } = await import('@ovh/core');
  const { harness } = await import('../unit/helpers');
  const { store, db } = harness();
  const id = store.create('/summary-usage').id;
  const profile = effectiveConfig([], false).values.profile;
  profile.live = { adapter: 'gpt-live' };
  profile.summary = { debounceSeconds: 0 };
  const worker = conversationSummary(store, id, profile, {
    key: () => () => 'unused-fixture',
    http: () =>
      Promise.resolve(
        Response.json({
          id: 'response_fixture',
          created_at: 1,
          model: 'gpt-6-luna',
          status: 'incomplete',
          incomplete_details: { reason: 'max_output_tokens' },
          output: [],
          usage: { input_tokens: 7, output_tokens: 9 },
        }),
      ),
  })!;
  try {
    const failed = new Promise<void>((resolve) => {
      const stop = store.subscribe((event) => {
        if (event.type === 'summary.failed') {
          stop();
          resolve();
        }
      });
    });
    worker.transcript('user', 'Check the summary receipt');
    worker.start();
    await failed;
    const result = usageReport(db, {
      from: '2026-12-10T12:00:00.000Z',
      until: '2026-12-11T00:00:00.000Z',
      offset: 0,
    });
    expect(result.evidence).toMatchObject([
      {
        source: 'summary',
        payer: 'operator',
        inputTokens: 7,
        outputTokens: 9,
        requests: 1,
        estimated: true,
      },
    ]);
    expect(result.knownUsd).toBeCloseTo(0.0000052, 10);
    expect(store.conversation.read(id).summary).toBeUndefined();
  } finally {
    worker.close();
    store.close();
  }
});
test('the paid probe sends nothing without --execute', () => {
  const result = Bun.spawnSync(['bun', 'run', 'test:titles-summaries-live', '--max-usd', '0.5'], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { PATH: process.env['PATH']! },
  });
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout.toString()) as object).toMatchObject({
    requests: 16,
    models: ['gpt-6-luna', 'gemini-helium'],
    executed: false,
  });
  const denied = Bun.spawnSync(['bun', 'run', 'test:titles-summaries-live'], {
    stdout: 'pipe',
    stderr: 'pipe',
  });
  expect(denied.exitCode).not.toBe(0);
  expect(denied.stderr.toString()).toContain('--max-usd');
});

test('an old summary profile stops the start before any state and names the lines', () => {
  const folder = mkdtempSync(join(tmpdir(), 'ovh-summary-config-'));
  const home = join(folder, 'home');
  mkdirSync(home);
  let runtime: ReturnType<typeof start> | undefined;
  try {
    writeFileSync(
      join(home, 'config.toml'),
      'config_version=1\n[profile]\nconversation_title_model="off"\n[profile.summary]\nadapter="responses"\nmodel="gpt-6-luna"\n',
    );
    expect(() => {
      runtime = start({ cwd: folder, home, port: 0 });
    }).toThrow(
      'Remove from [profile.summary]: adapter, model. Replace conversation_title_model = "off" with conversation_titles = false.',
    );
    expect(existsSync(join(home, 'state/runtime.sqlite'))).toBe(false);
  } finally {
    runtime?.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test('summaries use the voice key and typed replies keep the dispatcher key', async () => {
  const { effectiveConfig } = await import('@ovh/core');
  const { conversationSummary } = await import('../../packages/server/src/bootstrap/summary');
  const { backgroundKey } = await import('../../packages/server/src/bootstrap/background-roles');
  const { requireTextModel, typedModelRoute } =
    await import('../../packages/server/src/bootstrap/typed-model');
  const { secretStore } = await import('../../packages/server/src/platform/secrets');
  const { harness } = await import('../unit/helpers');
  const { modelTurn } = await import('../model-turn');
  const folder = mkdtempSync(join(tmpdir(), 'ovh-summary-credentials-'));
  const store = secretStore('file', { home: folder });
  await store.set('voice', 'fixture-voice-only');
  await store.set('text', 'fixture-text-only');
  const sent: { url: string; key: string }[] = [];
  let requested = () => {};
  const http = (url: unknown, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    sent.push({
      url: String(url),
      key: headers.get('x-goog-api-key') ?? headers.get('authorization') ?? '',
    });
    requested();
    return Promise.resolve(Response.json({ error: { message: 'no' } }, { status: 401 }));
  };
  try {
    for (const [adapter, host, key] of [
      ['gpt-live', 'api.openai.com', 'Bearer fixture-voice-only'],
      ['gemini-live', 'generativelanguage.googleapis.com', 'fixture-voice-only'],
    ] as const) {
      const h = harness();
      const id = h.store.create('/test').id;
      const profile = {
        ...effectiveConfig([], false).values.profile,
        live: { adapter, adapters: { [adapter]: { secrets: { api_key: 'secret:voice' } } } },
        secret_store: 'file',
        dispatcher: { adapter: 'openai', model: 'test', api_key: 'secret:text' },
        summary: { debounceSeconds: 1 },
      };
      const called = new Promise<void>((resolve) => {
        requested = resolve;
      });
      const worker = conversationSummary(h.store, id, profile, {
        key: backgroundKey(profile, { home: folder }),
        http,
      })!;
      try {
        worker.transcript('user', 'A decision.');
        worker.start();
        await Promise.race([
          called,
          Bun.sleep(3000).then(() => {
            throw new Error('Missing summary request');
          }),
        ]);
        expect(sent.at(-1)!.url).toContain(host);
        expect(sent.at(-1)!.key).toBe(key);
        await requireTextModel(typedModelRoute(profile, undefined, { home: folder }, http))
          .turn(modelTurn(), new AbortController().signal)
          .catch(() => {});
        expect(sent.at(-1)!.key).toBe('Bearer fixture-text-only');
      } finally {
        worker.close();
        h.store.close();
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('a summary response that cannot be applied still records the measured usage', async () => {
  const { conversationSummary } = await import('../../packages/server/src/bootstrap/summary');
  const { effectiveConfig, usageReport } = await import('@ovh/core');
  const { harness } = await import('../unit/helpers');
  const { store, db } = harness();
  const id = store.create('/summary-usage').id;
  const profile = effectiveConfig([], false).values.profile;
  profile.live = { adapter: 'gpt-live' };
  profile.summary = { debounceSeconds: 0 };
  const worker = conversationSummary(store, id, profile, {
    key: () => () => 'unused-fixture',
    http: () =>
      Promise.resolve(
        Response.json({
          id: 'response_fixture',
          created_at: 1,
          model: 'gpt-6-luna',
          status: 'incomplete',
          incomplete_details: { reason: 'max_output_tokens' },
          output: [],
          usage: { input_tokens: 7, output_tokens: 9 },
        }),
      ),
  })!;
  try {
    const failed = new Promise<void>((resolve) => {
      const stop = store.subscribe((event) => {
        if (event.type === 'summary.failed') {
          stop();
          resolve();
        }
      });
    });
    worker.transcript('user', 'Check the summary receipt');
    worker.start();
    await failed;
    const result = usageReport(db, {
      from: '2026-12-10T12:00:00.000Z',
      until: '2026-12-11T00:00:00.000Z',
      offset: 0,
    });
    expect(result.evidence).toMatchObject([
      {
        source: 'summary',
        payer: 'operator',
        inputTokens: 7,
        outputTokens: 9,
        requests: 1,
        estimated: true,
      },
    ]);
    expect(result.knownUsd).toBeCloseTo(0.0000052, 10);
    expect(store.conversation.read(id).summary).toBeUndefined();
  } finally {
    worker.close();
    store.close();
  }
});
