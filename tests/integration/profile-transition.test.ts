import { afterEach, expect, spyOn, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseId } from '@ovh/core/contracts';
import type { CapabilitySettings, EarconSettings, LiveSettings } from '@ovh/core/contracts';
import {
  applyTransition,
  configuration,
  createToken,
  listTokens,
  previewTransition,
  restoreTransition,
  start,
  trust,
  type LaunchOptions,
} from '@ovh/server';
import { main } from '../../apps/cli/index';
import { profilePath, unlockPath } from '../../packages/server/src/bootstrap/configuration';
import { settingsPath } from '../../packages/server/src/bootstrap/live-settings';
import { workspaceSettingsPath } from '../../packages/server/src/bootstrap/workspace-settings';
import { digest, writeLayer } from '../../packages/server/src/platform/runtime';
import { instructionCore } from '../../packages/server/src/bootstrap/live-instructions';
import { lookedToday } from '../fixtures/releases';
import { startTestRuntime } from '../fixtures/runtime';
import { client, geminiPeer } from './live-tool-helper';
import { cleanup, put, workspace } from './mcp-helpers';

afterEach(() => {
  for (const close of cleanup.splice(0).reverse()) close();
});

function plan(preview: string): string {
  const match = /ovh migrate apply ([a-z0-9_-]+\.[0-9a-f]{64})/i.exec(preview);
  expect(match?.[1]).toBeDefined();
  return match![1]!;
}

function cli(options: ReturnType<typeof workspace>, ...args: string[]) {
  return Bun.spawnSync(
    [process.execPath, resolve('apps/cli/index.ts'), ...args, '--home', options.home],
    {
      cwd: options.cwd,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );
}

function selected(runtime: ReturnType<typeof start>, cwd: string) {
  const id = runtime.store.conversations.selected(cwd)!;
  return runtime.store.session(id);
}

function snapshot(options: LaunchOptions) {
  const runtime = start(options);
  try {
    const session = selected(runtime, options.cwd);
    return {
      session: session.id,
      conversation: session.conversationId,
      names: runtime.tools.definitions().map(({ name }) => name),
      skills: runtime.sources.skills.map(({ name }) => name),
      tasks: runtime.store.snapshot(session.id).tasks,
      transcript: runtime.store.conversations.page(options.cwd, session.conversationId, 20).entries,
    };
  } finally {
    runtime.close();
  }
}

function seed(options: LaunchOptions, title: string) {
  const runtime = start(options);
  try {
    const { id, conversationId } = selected(runtime, options.cwd);
    runtime.store.transcript(id, {
      role: 'user',
      text: title,
      origin: 'typed',
      hearing: 'received',
    });
    const task = parseId('task', `task_${'1'.repeat(26)}`);
    runtime.store.putRecord({
      id: task,
      sessionId: id,
      conversationId,
      state: 'running',
      data: { agent: 'worker', title },
    });
    return { conversationId, task };
  } finally {
    runtime.close();
  }
}

test('a fresh installation starts without a migration choice or terminal input', async () => {
  const options = workspace();
  expect(previewTransition(options)).toContain('No named settings');
  expect(restoreTransition(options)).toContain('no imported settings');
  expect(configuration(options).canCreateDefault).toBe(true);
  lookedToday(options.home);
  const process = Bun.spawn(
    [
      Bun.argv[0]!,
      resolve('apps/cli/index.ts'),
      '--home',
      options.home,
      '--port',
      '0',
      '--no-open',
    ],
    { cwd: options.cwd, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
  );
  try {
    const output = await process.stdout.getReader().read();
    expect(new TextDecoder().decode(output.value)).toContain('http://127.0.0.1:');
  } finally {
    process.kill();
    await process.exited;
  }
  expect(existsSync(workspaceSettingsPath(options.home, options.cwd))).toBe(false);
  expect(existsSync(join(options.home, 'profiles'))).toBe(false);
});

test('one configuration moves only after confirmation and preserves the exact selected conversation', () => {
  const options = workspace('default_profile="solo"\n');
  const file = profilePath(options.home, 'solo');
  const content = 'config_version=1\n[profile.live]\nadapter="fake"\n[profile.tools]\nenabled=[]\n';
  put(file, content);
  const before = snapshot(options);
  const preview = cli(options, 'migrate', 'preview');
  expect(preview.exitCode).toBe(0);
  const code = plan(preview.stdout.toString());
  expect(code).toStartWith('solo.');
  expect(existsSync(workspaceSettingsPath(options.home, options.cwd))).toBe(false);
  expect(snapshot(options)).toEqual(before);
  const applied = cli(options, 'migrate', 'apply', code);
  expect(applied.stdout.toString()).toContain('Settings imported');
  expect(applied.exitCode).toBe(0);
  const path = workspaceSettingsPath(options.home, options.cwd);
  const saved = readFileSync(path, 'utf8');
  expect(snapshot(options)).toEqual(before);
  expect(cli(options, 'migrate', 'apply', code).stdout.toString()).toContain('already applied');
  expect(previewTransition(options)).toContain('already uses imported settings');
  expect(readFileSync(path, 'utf8')).toBe(saved);
  expect(readFileSync(file, 'utf8')).toBe(content);
  expect(cli(options, 'migrate', 'restore').exitCode).toBe(0);
  expect(existsSync(path)).toBe(false);
  expect(readdirSync(join(options.home, 'state/workspaces'))).toHaveLength(1);
  expect(snapshot(options)).toEqual(before);
});

function conflicting() {
  const options = workspace('default_profile="one"\n[profile]\nlanguage="de-DE"\n');
  const { cwd, home, root } = options;
  const second = join(root, 'second');
  mkdirSync(second);
  for (const name of ['one', 'two']) {
    put(
      profilePath(home, name),
      `config_version=1
state_path="state/${name}.sqlite"
[profile]
prompt="Prompt for ${name}"
[profile.live]
adapter="fake"
[profile.tools]
enabled=[]
[profile.sources]
skill_paths=["skills"]
`,
    );
    put(
      join(home, 'profiles', name, 'skills', name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: Skill for ${name}\n---\nFollow this instruction.\n`,
    );
  }
  put(unlockPath(home, 'one'), 'config_version=1\n[profile]\nlanguage="fr-FR"\n');
  put(
    unlockPath(home, 'two'),
    'config_version=1\n[profile]\nlanguage="en-GB"\n[profile.tools]\nenabled=["read"]\n',
  );
  put(join(cwd, '.ovh/config.toml'), 'config_version=1\ndefault_profile="two"\n');
  put(profilePath(join(cwd, '.ovh'), 'two'), 'config_version=1\n[profile]\nlanguage="it-IT"\n');
  return { options, second };
}

test('two profiles keep their original databases, tool permissions, task IDs and skills in two folders', () => {
  const { options, second } = conflicting();
  const { home } = options;
  const one = { ...options, profile: 'one' };
  const two = { ...options, profile: 'two' };
  const first = seed(one, 'Original conversation');
  const other = seed(two, 'Another conversation');
  createToken(two, 'other-sender', true);
  expect(configuration(options).statePath).toBe(join(home, 'state/one.sqlite'));
  expect(configuration(options).config.values.profile.language).toBe('fr-FR');
  expect(configuration(two).config.values.profile.language).toBe('en-GB');
  const untrusted = previewTransition(options);
  expect(untrusted).toContain('Suggested from the previous start: "one"');
  expect(untrusted).not.toContain('it-IT');
  trust(options);
  const before = snapshot(options);
  expect(before.names).toContain('read');
  expect(before.conversation).toBe(other.conversationId);
  expect(configuration(options).config.values.profile.language).toBe('it-IT');
  const original = snapshot(one);
  expect(original.names).not.toContain('read');
  expect(original.skills).toEqual(['one']);
  expect(original.tasks).toMatchObject([{ id: first.task, state: 'unknown' }]);
  expect(original.transcript.filter(({ role }) => role === 'user').map(({ text }) => text)).toEqual(
    ['Original conversation'],
  );
  expect(original.conversation).toBe(first.conversationId);
  const preview = previewTransition(one);
  expect(preview).toContain('Suggested from the previous start: "two"');
  expect(preview).toContain('To keep for this folder: "one"');
  expect(preview).toContain('To leave in its original files: "two"');
  expect(preview).toContain('profile.tools.enabled": ["read"] (unlock:two) [selected: []');
  expect(preview).toContain('state/two.sqlite');
  expect(preview).toContain('profile:project:two');
  expect(snapshot(options)).toEqual(before);
  expect(applyTransition(options, plan(preview))).toContain('imported');
  expect(configuration(options).statePath).toBe(configuration(one).statePath);
  expect(snapshot(options)).toEqual(original);
  expect(listTokens(options)).toEqual([]);
  expect(listTokens(two)).toMatchObject([{ sender: 'other-sender', submit: true }]);
  expect(snapshot(two)).toEqual(before);
  const file = profilePath(home, 'one');
  const originalProfile = readFileSync(file, 'utf8');
  put(file, originalProfile.replace('Prompt for one', 'Edited original prompt'));
  const imported = instructionCore(configuration(options));
  expect(imported.core[0]).toEqual({
    source: `${workspaceSettingsPath(home, options.cwd)} (layers.global.profile.prompt)`,
    text: 'Prompt for one',
  });
  const explicit = instructionCore(configuration(one));
  expect(explicit.core[0]).toEqual({
    source: `${file} (profile.prompt)`,
    text: 'Edited original prompt',
  });
  expect(imported.core.at(-1)?.source).toContain('(layers.unlock.profile.language)');
  expect(explicit.core.at(-1)?.source).toContain('/profiles/one/unlock.toml (profile.language)');
  const unrelated = { ...options, cwd: second };
  expect(configuration(unrelated).workspace).toBeUndefined();
  expect(configuration(unrelated).config.projectTrusted).toBe(false);
  expect(configuration(unrelated).statePath).toBe(configuration(one).statePath);
  expect(snapshot(unrelated).conversation).not.toBe(first.conversationId);
  expect(restoreTransition(options)).toContain('Previous start restored');
  expect(snapshot(options)).toEqual(before);
  expect(snapshot(one)).toEqual(original);
});

async function request<T>(url: string, route: string, body?: object): Promise<T> {
  const endpoint = new URL(route, url);
  const response = await fetch(
    endpoint,
    body && {
      method: 'PUT',
      body: JSON.stringify(body),
      headers: { Origin: endpoint.origin, 'Content-Type': 'application/json' },
    },
  );
  expect(response.status).toBe(200);
  return (await response.json()) as T;
}

test('the imported browser values retain their precedence and later writes leave old settings intact', async () => {
  const { options, second } = conflicting();
  const { home, cwd } = options;
  const oldUnlock = unlockPath(home, 'one');
  const originalUnlock = readFileSync(oldUnlock, 'utf8');
  const oldBrowser = settingsPath(home, cwd, 'one');
  const projectPrefs = join(home, 'state/preferences/projects', `${digest.hash(cwd)}.toml`);
  const model = 'gemini-4-live';
  for (const name of ['one', 'two']) {
    put(
      profilePath(home, name),
      `config_version=1
[profile]
prompt="Fixture conversation"
[profile.live]
adapter="gemini-live"
[profile.live.adapters.gemini-live]
model="${model}"
voice="Kore"
[profile.live.adapters.gemini-live.secrets]
api_key="env:FIXTURE_${name.toUpperCase()}"
[profile.tools]
enabled=[]
`,
    );
  }
  writeLayer(join(home, 'state/preferences/language.toml'), { language: 'de-DE' });
  writeLayer(projectPrefs, { language: 'fr-FR' });
  writeLayer(oldBrowser, {
    live: {
      language: 'it-IT',
      adapters: { 'gemini-live': { configVersion: 1, values: { voice: 'Puck' } } },
    },
    earcons: { enabled: false, assets: { ready: 'off' } },
  });
  writeLayer(settingsPath(home, cwd, 'two'), { live: { language: 'en-GB' } });
  trust(options);
  const original = readFileSync(oldBrowser, 'utf8');
  const preview = previewTransition({ ...options, profile: 'one' });
  expect(preview).toContain('"saved_language.folderProfile": "it-IT"');
  expect(preview).toContain('Environment or configured reference');
  expect(preview).toContain('value differs');
  expect(preview).not.toContain('FIXTURE_ONE');
  expect(preview).not.toContain('FIXTURE_TWO');

  async function visit(
    launch: LaunchOptions,
    run: (url: string, peer: ReturnType<typeof geminiPeer>) => Promise<void>,
  ) {
    const peer = geminiPeer();
    const runtime = startTestRuntime(launch, {
      liveSockets: peer.factory,
      liveModelGet: () => {
        throw new Error('Model catalog should not be requested');
      },
      secrets: {
        registry: new Map([
          [
            'env',
            {
              get: (name: string) => Promise.resolve(`synthetic-${name}`),
              set: () => Promise.reject(new Error('Unexpected secret write')),
            },
          ],
        ]),
      },
    });
    try {
      await run(runtime.url, peer);
    } finally {
      runtime.close();
    }
  }

  const live = '/v1/settings/live?catalog=false';
  const sound = '/v1/settings/earcons';
  const capabilities = '/v1/settings/capabilities';
  await visit({ ...options, profile: 'one' }, async (url) => {
    expect((await request<CapabilitySettings>(url, capabilities)).file).toBe(oldUnlock);
    const value = await request<LiveSettings>(url, live);
    expect(value.language).toMatchObject({ value: 'fr-FR', origin: 'project-settings' });
    expect(
      value.adapters.find((adapter) => adapter.descriptor.id === 'gemini-live')?.values,
    ).toMatchObject({ voice: 'Puck', model });
    expect((await request<EarconSettings>(url, sound)).values).toMatchObject({ enabled: false });
    expect(() => applyTransition(options, plan(preview))).toThrow('already running');
  });
  applyTransition(options, plan(preview));
  expect(
    configuration(options).config.values.profile.live.adapters?.['gemini-live']?.secrets,
  ).toEqual({ api_key: 'env:FIXTURE_ONE' });
  await visit(options, async (url) => {
    expect((await request<CapabilitySettings>(url, capabilities)).file).toBe(
      workspaceSettingsPath(home, cwd),
    );
    const value = await request<LiveSettings>(url, live);
    expect(value.language).toMatchObject({ value: 'fr-FR', origin: 'project-settings' });
    expect(
      value.adapters.find((adapter) => adapter.descriptor.id === 'gemini-live')?.values,
    ).toMatchObject({ voice: 'Puck', model });
    expect((await request<EarconSettings>(url, sound)).values).toMatchObject({
      enabled: false,
      assets: { ready: 'off' },
    });
    expect(
      (await request<LiveSettings>(url, live, { scope: 'project', language: null })).language,
    ).toMatchObject({
      value: 'it-IT',
      origin: 'browser-settings',
    });
    await request(url, capabilities, { tools: { read: true } });
    await request(url, sound, { enabled: true });
    expect(() => restoreTransition(options)).toThrow('already running');
  });
  expect(readFileSync(oldUnlock, 'utf8')).toBe(originalUnlock);
  expect(readFileSync(oldBrowser, 'utf8')).toBe(original);
  await visit(options, async (url, peer) => {
    expect((await request<EarconSettings>(url, sound)).values.enabled).toBe(true);
    expect((await request<LiveSettings>(url, live)).language?.value).toBe('it-IT');
    expect((await request<LiveSettings>(url, live, { language: null })).language).toMatchObject({
      value: 'de-DE',
      origin: 'global-settings',
    });
    const connection = await client(url, cleanup);
    try {
      expect(peer.frames[0]?.setup).toMatchObject({
        model: `models/${model}`,
        generationConfig: {
          speechConfig: {
            languageCode: 'de-DE',
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: 'Puck' },
            },
          },
        },
      });
    } finally {
      connection.ws.close();
      await connection.closed;
    }
  });
  await visit({ ...options, cwd: second }, async (url) => {
    expect((await request<LiveSettings>(url, live)).language?.value).toBe('de-DE');
    expect((await request<EarconSettings>(url, sound)).values.enabled).toBe(true);
  });
  restoreTransition(options);
  await visit({ ...options, profile: 'one' }, async (url) => {
    expect((await request<EarconSettings>(url, sound)).values.enabled).toBe(false);
    expect((await request<LiveSettings>(url, live)).language?.value).toBe('it-IT');
  });
});

test('changed configuration invalidates the plan and an unavailable choice stays deferred', () => {
  const { options } = conflicting();
  const { home, cwd } = options;
  const two = { ...options, profile: 'two' };
  const path = workspaceSettingsPath(home, cwd);
  const old = plan(previewTransition(two));
  put(unlockPath(home, 'two'), 'config_version=1\n[profile.tools]\nenabled=[]\n');
  expect(() => applyTransition(options, old)).toThrow('Settings changed since the preview');
  expect(existsSync(path)).toBe(false);
  expect(() => applyTransition(options, 'no-plan')).toThrow('supply the plan');
  expect(() => previewTransition({ ...options, profile: '../unknown' })).toThrow('Invalid profile');
  trust(options);
  const first = plan(previewTransition({ ...options, profile: 'one' }));
  const second = plan(previewTransition(two));
  applyTransition(options, first);
  expect(() => applyTransition(options, second)).toThrow('already uses imported settings');
  put(join(home, 'config.toml'), 'config_version=1\n');
  expect(() => configuration(options)).toThrow('no longer trusted');
  expect(configuration(two).config.projectTrusted).toBe(false);
  put(path, 'bad-settings-fixture');
  expect(() => configuration(options)).toThrow(
    'Could not read the imported working folder settings',
  );
  expect(restoreTransition(options)).toContain('Previous start restored');
  put(profilePath(home, 'two'), 'bad-profile-fixture');
  expect(previewTransition({ ...options, profile: 'one' })).toContain(
    'Could not resolve this configuration',
  );
  expect(() => previewTransition(two)).toThrow('Inspect its configuration files locally');
  expect(() => main(['migrate', 'invalid', '--home', home])).toThrow('Usage: ovh migrate');
});

test('the command entry point previews, applies and restores only the requested working folder', () => {
  const { options } = conflicting();
  const cwd = spyOn(process, 'cwd').mockReturnValue(options.cwd);
  const log = spyOn(console, 'log').mockImplementation(() => {});
  try {
    void main(['migrate', 'preview', '--profile', 'two', '--home', options.home]);
    const code = plan(String(log.mock.lastCall?.[0]));
    void main(['migrate', 'apply', code, '--home', options.home]);
    expect(configuration(options).config.values.profile.tools?.enabled).toEqual(['read']);
    void main(['migrate', 'restore', '--home', options.home]);
    expect(configuration(options).config.values.profile.tools?.enabled).toEqual([]);
  } finally {
    log.mockRestore();
    cwd.mockRestore();
  }
});

test('an unfinished default can still set up when a named configuration exists only in a trusted project', () => {
  const options = workspace();
  const project = profilePath(join(options.cwd, '.ovh'), 'project-only');
  put(project, 'config_version=1\n[profile.live]\nadapter="fake"\n[profile.tools]\nenabled=[]\n');
  expect(previewTransition(options)).toContain('No named settings');
  expect(() => previewTransition({ ...options, profile: 'project-only' })).toThrow(
    'Could not resolve',
  );
  trust(options);
  expect(previewTransition(options)).toContain('still needs setup');
  const named = { ...options, profile: 'project-only' };
  const proposal = previewTransition(named);
  expect(proposal).toContain('Suggested from the previous start: "default"');
  expect(configuration(named).profileFile).toBe(project);
  applyTransition(options, plan(proposal));
  expect(configuration(options).config.values.profile.live.adapter).toBe('fake');
  expect(configuration(options).config.values.profile.tools?.enabled).toEqual([]);
});

test('the usage command follows the imported database and the explicit original selection', () => {
  const { options } = conflicting();
  trust(options);
  for (const [profile, usd] of [
    ['one', 1.25],
    ['two', 5.5],
  ] as const) {
    const runtime = start({ ...options, profile });
    try {
      runtime.store.usage.record(
        'usage-fixture',
        {
          source: 'text',
          payer: 'operator',
          executionRoute: 'direct_model_api',
          sessionId: selected(runtime, options.cwd).id,
          provider: 'fixture',
        },
        { requests: 1, usd },
      );
    } finally {
      runtime.close();
    }
  }

  const total = (...args: string[]) => {
    const report = cli(
      options,
      'usage',
      '--from',
      '2000-01-01T00:00:00Z',
      '--until',
      '2100-01-01T00:00:00Z',
      ...args,
    );
    expect(report.exitCode).toBe(0);
    return (JSON.parse(report.stdout.toString()) as { knownUsd: number }).knownUsd;
  };
  expect(total()).toBe(5.5);
  applyTransition(options, plan(previewTransition({ ...options, profile: 'one' })));
  expect(total()).toBe(1.25);
  expect(total('--profile', 'two')).toBe(5.5);
  restoreTransition(options);
  expect(total()).toBe(5.5);
});
