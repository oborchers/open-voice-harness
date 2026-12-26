// TRANSITION CODE for the update from v0.14.0. Delete this test and its fixtures after the next
// release, together with previous-release.ts in packages/core and packages/live.
import { afterEach, expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { geminiModels } from '../../packages/live/src/gemini-models';
import { settingsPath } from '../../packages/server/src/bootstrap/live-settings';
import { doctor } from '../../packages/server/src/bootstrap/doctor';
import type { CapabilitySettings, ConversationPage, ConversationView } from '@ovh/core/contracts';
import { createReleasedDatabase } from '../fixtures/runtime-database';
import { startTestRuntime } from '../fixtures/runtime';

const close: (() => unknown)[] = [];
afterEach(() => {
  for (const done of close.splice(0).reverse()) done();
});

/** A file that v0.14.0 wrote with its setup and settings, or accepted as written by hand. */
const released = (name: string) =>
  readFileSync(new URL(`../fixtures/release-v0.14.0/${name}.toml`, import.meta.url), 'utf8');

function put(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** An installation of v0.14.0: its files, and its database with a conversation in this folder. */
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
  const db = createReleasedDatabase(join(options.home, 'state/runtime.sqlite'));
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

const providers = [
  {
    name: 'gpt',
    adapter: 'gpt-live',
    saved: { voice: 'marin', maxCostUsd: 2 },
    setup: { model: 'gpt-live-1.2', responsesModel: 'gpt-6-luna' },
    hints: [
      'Ignoring transport = "websocket", audioFormat = "pcm16", interruptionSource = "local" in the saved settings of gpt-live. Voice now always runs over WebRTC. Saving a model or call setting removes them.',
    ],
  },
  {
    name: 'gemini',
    adapter: 'gemini-live',
    saved: { model: 'gemini-live-1', voice: 'Puck', maxCostUsd: 2 },
    setup: { startSensitivity: 'low', silenceDurationMs: 300 },
    hints: [
      'Ignoring transport = "websocket", interruptionSource = "provider" in [profile.live.adapters.gemini-live]. You can delete them.',
      'Ignoring transport = "websocket", interruptionSource = "local" in the saved settings of gemini-live. Google now detects interruptions. Saving a model or call setting removes them.',
      'Reading model = "gemini-4-live" in the saved settings of gemini-live as gemini-live-1. Saving a model or call setting removes them.',
    ],
  },
];

for (const provider of providers)
  test(`a ${provider.adapter} installation of v0.14.0 starts with its settings and conversation`, async () => {
    const options = installation({
      'profiles/default/profile.toml': released(`profile.${provider.name}`),
      'profiles/default/unlock.toml': released(`unlock.${provider.name}`),
      saved: released(`saved.${provider.name}`),
    });
    const said = hints();
    const app = start(options);
    const { profile } = app.config.values;
    expect(profile.live.adapter).toBe(provider.adapter);
    // Saved settings win over the profile, so the lower cost limit stays.
    expect(profile.live.adapters![provider.adapter]).toMatchObject({
      ...provider.setup,
      ...provider.saved,
    });
    expect(profile.summary).toEqual({ enabled: false });
    expect(profile.tools?.enabled).toContain('agent_submit');
    expect(profile.tools?.enabled).not.toContain('bash');
    expect(profile.agent_jobs?.agents).toEqual(['claude']);
    const capabilities = await read<CapabilitySettings>(app.url, '/v1/settings/capabilities');
    expect(capabilities.agentTargets?.map(({ name }) => name)).toContain('claude');
    await expectConversation(app.url);
    for (const hint of provider.hints) expect(said()).toContain(hint);
    app.close();
    const warnings = await doctorWarnings(options);
    for (const hint of provider.hints) expect(warnings).toContain(hint);
  });

const everyLine = (adapter: string) =>
  released('every-line').replace('adapter="gpt-live"\n', `adapter="${adapter}"\n`);
const block = (id: string) => `[profile.live.adapters.${id}]. `;
const everyHint = [
  'Ignoring removed auth.reply_bridge_token_id. Remove it from the configuration.',
  'Ignoring conversation_title_model. Titles now use the voice provider. You can delete the line.',
  'Ignoring [profile.dispatcher]. The voice provider now answers typed messages. You can delete the block.',
  'Ignoring inputBufferSeconds in [profile.idle]. You can delete them.',
  'Ignoring bufferSeconds in [profile.recovery]. You can delete them.',
  'Ignoring startupMs, minMs, maxMs, backlogMs, trimBacklogSilence in [profile.player]. You can delete them.',
  'Ignoring backlogMs, sustainedBacklogSeconds in [profile.report]. You can delete them.',
  'Ignoring transport = "websocket", audioFormat = "pcm16", interruptionSource = "local", typedResponseSpoken = true in ' +
    'PLACE_GPT' +
    'Voice now always runs over WebRTC. You can delete them.',
  `Ignoring transport = "websocket", interruptionSource = "local" in ${block('gemini-live')}Google now detects interruptions. You can delete them.`,
  `Reading model = "gemini-4-live" in [profile.live.adapters.gemini-live] as gemini-live-1. You can delete them.`,
  `Ignoring transport = "websocket" in ${block('fake')}You can delete them.`,
].map((hint) => hint.replace('PLACE_GPT', block('gpt-live')));

for (const adapter of ['gpt-live', 'gemini-live', 'fake'])
  test(`every line removed since v0.14.0 still starts, with ${adapter} selected`, async () => {
    const options = installation({ 'config.toml': everyLine(adapter) });
    const said = hints();
    const app = start(options);
    const { profile } = app.config.values;
    expect(profile.live.adapter).toBe(adapter);
    expect(profile.live.adapters!['gpt-live']).toEqual({
      responsesModel: 'gpt-6-luna',
      maxCostUsd: 3,
    });
    expect(profile.live.adapters!['gemini-live']).toEqual({
      model: geminiModels[0],
      maxCostUsd: 4,
    });
    expect(profile.summary).toEqual({ maxUsdPerHour: 1 });
    expect(profile.player).not.toHaveProperty('startupMs');
    await expectConversation(app.url);
    for (const hint of everyHint) expect(said()).toContain(hint);
    app.close();
    const warnings = await doctorWarnings(options);
    for (const hint of everyHint) expect(warnings).toContain(hint);
  });

test('a summary adapter that used no provider starts no paid summaries or titles', () => {
  const config =
    'config_version=1\n[profile]\nconversation_title_model="summary"\n' +
    '[profile.summary]\nadapter="fake"\n[profile.live]\nadapter="gpt-live"\n' +
    '[profile.live.adapters.gpt-live]\nresponsesModel="gpt-6-luna"\n';
  hints();
  const app = start(installation({ 'config.toml': config }));
  expect(app.config.values.profile.summary).toEqual({ enabled: false });
  expect(app.config.values.profile.conversation_titles).toBe(false);
});

test('a typo is still a start error', () => {
  const typo = (line: string) => () =>
    start(installation({ 'config.toml': `config_version=1\n${line}\n` }));
  expect(typo('[profile.player]\nstartupMz=1')).toThrow('unknown field profile.player.startupMz');
  expect(
    typo(
      '[profile.live]\nadapter="gpt-live"\n[profile.live.adapters.gpt-live]\nresponsesModel="gpt-6-luna"\ntransprot="websocket"',
    ),
  ).toThrow('Invalid adapter setting: transprot');
});
