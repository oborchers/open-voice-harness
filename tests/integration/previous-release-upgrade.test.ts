// The update from the previous release, v0.15.0. After the next release, take the fixtures from
// that release. The from-v0.14.0 files are TRANSITION CODE: delete them and their cases then,
// together with previous-release.ts in packages/core and packages/live.
import { Database } from 'bun:sqlite';
import { afterEach, expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { settingsPath } from '../../packages/server/src/bootstrap/live-settings';
import { doctor } from '../../packages/server/src/bootstrap/doctor';
import type { CapabilitySettings, ConversationPage, ConversationView } from '@ovh/core/contracts';
import { startTestRuntime } from '../fixtures/runtime';

const close: (() => unknown)[] = [];
afterEach(() => {
  for (const done of close.splice(0).reverse()) done();
});

/** A file that v0.15.0 wrote itself, or one of v0.14.0 that it started with and left as it was. */
const released = (name: string) =>
  readFileSync(new URL(`../fixtures/release-v0.15.0/${name}`, import.meta.url), 'utf8');

/** The database that v0.15.0 created, with one conversation in the folder /tmp/ovh-example. */
function releasedDatabase(path: string): Database {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true, strict: true });
  db.exec(released('database.sql'));
  return db;
}

function put(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** An installation of v0.15.0: its files, and its database with a conversation in this folder. */
function installation(files: Record<string, string>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-upgrade-')));
  close.push(() => rmSync(root, { recursive: true, force: true }));
  const options = { home: join(root, 'global'), cwd: join(root, 'work'), port: 0 };
  mkdirSync(options.cwd);
  for (const [path, text] of Object.entries(files))
    put(
      path === 'saved'
        ? settingsPath(options.home, options.cwd, 'default')
        : join(options.home, path),
      text,
    );
  const db = releasedDatabase(join(options.home, 'state/runtime.sqlite'));
  db.query("UPDATE sessions SET folder=?, value=json_set(value, '$.folder', ?)").run(
    options.cwd,
    options.cwd,
  );
  db.query('UPDATE selected_conversations SET folder=?').run(options.cwd);
  db.close();
  return options;
}

function hints() {
  const spy = spyOn(console, 'warn').mockImplementation(() => {});
  close.push(() => spy.mockRestore());
  return () => spy.mock.calls.map(([message]) => String(message));
}

const native = {
  get: () => Promise.resolve('fixture-key'),
  set: () => Promise.resolve(),
  remove: () => Promise.resolve(),
};

function start(options: ReturnType<typeof installation>) {
  const app = startTestRuntime(options, {
    secrets: { native, service: 'ovh-test-upgrade' },
    liveModelGet: () => Promise.reject(new Error('Offline fixture')),
  });
  close.push(() => app.close());
  return app;
}

async function read<Body>(url: string, path: string): Promise<Body> {
  const response = await fetch(new URL(path, url), { headers: { Origin: new URL(url).origin } });
  expect(response.status).toBe(200);
  return (await response.json()) as Body;
}

async function expectConversation(url: string) {
  const { selectedId } = await read<ConversationPage>(url, '/v1/conversations');
  const view = await read<ConversationView>(url, `/v1/conversations/${selectedId}`);
  expect(view.conversation.title).toBe('Use PostgreSQL for the ledger.');
  expect(JSON.stringify(view.entries)).toContain('I will keep that decision.');
}

async function doctorWarnings(options: ReturnType<typeof installation>) {
  const offline = spyOn(globalThis, 'fetch').mockImplementation((() =>
    Promise.resolve(new Response(null, { status: 503 }))) as unknown as typeof fetch);
  try {
    const checks = await doctor(options);
    expect(checks.filter(({ message }) => message.startsWith('Configuration is invalid'))).toEqual(
      [],
    );
    return checks.filter(({ status }) => status === 'WARN').map(({ message }) => message);
  } finally {
    offline.mockRestore();
  }
}

const modelHint = 'Ignoring saved model settings. Models follow the voice provider.';
const summaryHint =
  'Reading adapter = "none" in [profile.summary] as enabled = false. Write that line instead.';
const targetsHint = 'Ignoring profile.voice_agent_targets. You can delete it.';
const providers = [
  {
    adapter: 'gpt-live',
    short: 'gpt',
    settings: { model: 'gpt-live-1.2', responsesModel: 'gpt-6-luna', voice: 'marin' },
    hints: [
      'Ignoring transport = "websocket", audioFormat = "pcm16", interruptionSource = "local" in the saved settings of gpt-live. Voice now always runs over WebRTC. Saving a model or call setting removes them.',
    ],
  },
  {
    adapter: 'gemini-live',
    short: 'gemini',
    settings: { model: 'gemini-live-1', voice: 'Puck', silenceDurationMs: 300 },
    hints: [
      'Ignoring transport = "websocket", interruptionSource = "provider" in [profile.live.adapters.gemini-live]. You can delete them.',
      'Ignoring transport = "websocket", interruptionSource = "local" in the saved settings of gemini-live. Google now detects interruptions. Saving a model or call setting removes them.',
      'Reading model = "gemini-4-live" in the saved settings of gemini-live as gemini-live-1. Saving a model or call setting removes them.',
    ],
  },
];
const origins = [
  { name: 'set up with v0.15.0', folder: '', hints: () => [] as string[] },
  {
    name: 'set up with v0.14.0',
    folder: 'from-v0.14.0/',
    hints: (own: string[]) => [summaryHint, targetsHint, modelHint, ...own],
  },
];

for (const provider of providers)
  for (const origin of origins)
    test(`a ${provider.adapter} installation ${origin.name} starts with its settings and conversation`, async () => {
      const file = (name: string) => released(`${origin.folder}${name}.${provider.short}.toml`);
      const options = installation({
        'profiles/default/profile.toml': file('profile'),
        'profiles/default/unlock.toml': file('unlock'),
        saved: file('saved'),
      });
      const said = hints();
      const app = start(options);
      const { profile } = app.config.values;
      expect(profile.live.adapter).toBe(provider.adapter);
      // Saved settings win over the profile, so the lower cost limit stays.
      expect(profile.live.adapters![provider.adapter]).toMatchObject({
        ...provider.settings,
        maxCostUsd: 2,
      });
      expect(profile.summary?.enabled).toBe(false);
      expect(profile.conversation_titles).toBe(false);
      expect(profile.tools?.enabled).toContain('agent_submit');
      expect(profile.tools?.enabled).not.toContain('bash');
      const capabilities = await read<CapabilitySettings>(app.url, '/v1/settings/capabilities');
      expect(capabilities.agentTargets?.map(({ name }) => name)).toContain('claude');
      await expectConversation(app.url);
      const expected = origin.hints(provider.hints);
      expect([...new Set(said())].sort()).toEqual([...expected].sort());
      app.close();
      const warnings = await doctorWarnings(options);
      for (const hint of expected) expect(warnings).toContain(hint);
    });

/** Lines that only a hand wrote are no longer read, so they stop the start like any unknown line. */
test.each([
  ['[profile.player]\nstartupMs=1', 'unknown field profile.player.startupMs'],
  ['[profile.dispatcher]\nadapter="openai"', 'unknown field profile.dispatcher'],
  [
    '[profile.live]\nadapter="gpt-live"\n[profile.live.adapters.gpt-live]\nresponsesModel="gpt-6-luna"\ndelegation="client"',
    'Invalid adapter setting: delegation',
  ],
  ['[profile.player]\nstartupMz=1', 'unknown field profile.player.startupMz'],
])('%s is a start error', (lines, message) => {
  expect(() => start(installation({ 'config.toml': `config_version=1\n${lines}\n` }))).toThrow(
    message,
  );
});
