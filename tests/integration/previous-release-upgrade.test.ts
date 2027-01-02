// The update from the previous release, v0.15.0. After the next release, take the fixtures from
// that release. The from-v0.14.0 files are TRANSITION CODE: delete them and their cases then,
// together with previous-release.ts in packages/core and packages/live.
import { Database } from 'bun:sqlite';
import { afterEach, expect, spyOn, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { settingsPath } from '../../packages/server/src/bootstrap/live-settings';
import { doctor } from '../../packages/server/src/bootstrap/doctor';
import { workspaceSettingsPath } from '../../packages/server/src/bootstrap/workspace-settings';
import type {
  Artifact,
  CanvasResult,
  CapabilitySettings,
  ConversationArtifacts,
  ConversationPage,
  ConversationView,
} from '@ovh/core/contracts';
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

const providers = [
  {
    adapter: 'gpt-live',
    short: 'gpt',
    settings: { model: 'gpt-live-1.2', responsesModel: 'gpt-6-luna', voice: 'marin' },
  },
  {
    adapter: 'gemini-live',
    short: 'gemini',
    settings: { model: 'gemini-live-1', voice: 'Puck', silenceDurationMs: 300 },
  },
];
const origins = [
  { name: 'set up with v0.15.0', folder: '', old: false },
  { name: 'set up with v0.14.0', folder: 'from-v0.14.0/', old: true },
];

const filesOf = (folder: string, short: string) => {
  const file = (name: string) => released(`${folder}${name}.${short}.toml`);
  return {
    'profiles/default/profile.toml': file('profile'),
    'profiles/default/unlock.toml': file('unlock'),
    saved: file('saved'),
  };
};

/** Where an installation keeps each of these files. */
const places = (options: ReturnType<typeof installation>) => [
  join(options.home, 'profiles/default/profile.toml'),
  join(options.home, 'profiles/default/unlock.toml'),
  settingsPath(options.home, options.cwd, 'default'),
];

const contents = (paths: string[]) => paths.map((path) => readFileSync(path, 'utf8'));
const copy = (path: string) => `${path}.v0.14.0.bak`;
const rewroteHint = (path: string) =>
  `Rewrote lines of v0.14.0 in ${path}. The old file is kept as ${copy(path)}.`;
const oldHint = (path: string) =>
  `${path} has lines of v0.14.0. OVH rewrites them at the next start and keeps a copy beside it.`;

test('a text and a task that v0.15.0 stored stay readable, without a topic', async () => {
  const options = installation(filesOf('', 'gpt'));
  const db = new Database(join(options.home, 'state/runtime.sqlite'), { strict: true });
  const { id: session } = db.query('SELECT id FROM sessions').get() as { id: string };
  const [text, task] = (JSON.parse(released('work.json')) as { id: string }[]).map((record) => ({
    ...record,
    sessionId: session,
    ...('conversationId' in record ? { conversationId: session.replace('ses_', 'conv_') } : {}),
  }));
  for (const record of [text!, task!])
    db.query('INSERT INTO records(id,session_id,value) VALUES(?,?,?)').run(
      record.id,
      session,
      JSON.stringify(record),
    );
  db.close();
  const app = start(options);
  const { selectedId } = await read<ConversationPage>(app.url, '/v1/conversations');
  const listed = await read<ConversationArtifacts>(
    app.url,
    `/v1/conversations/${selectedId}/artifacts`,
  );
  expect(listed.artifacts).toMatchObject([{ title: 'Tile order', state: 'open' }]);
  expect(listed.artifacts[0]).not.toHaveProperty('topic');
  const shown = await read<Artifact>(app.url, `/v1/artifacts/${text!.id}`);
  expect(shown.data.text).toBe('Grey tiles.');
  expect(app.store.record(task!.id)!.data).toMatchObject({ title: 'Order the floor tiles' });
});

test('a text of v0.15.0 takes its first look, a change, an undo and a restart', async () => {
  const options = installation(filesOf('', 'gpt'));
  const db = new Database(join(options.home, 'state/runtime.sqlite'), { strict: true });
  const { id: session } = db.query('SELECT id FROM sessions').get() as { id: string };
  const [text] = JSON.parse(released('work.json')) as { id: string }[];
  db.query('INSERT INTO records(id,session_id,value) VALUES(?,?,?)').run(
    text!.id,
    session,
    JSON.stringify({ ...text, sessionId: session }),
  );
  db.close();
  const first = start(options);
  const act = async (url: string, body: object) => {
    const response = await fetch(new URL(`/v1/artifacts/${text!.id}`, url), {
      method: 'POST',
      headers: { Origin: new URL(url).origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as Artifact;
  };
  expect((await act(first.url, { action: 'seen', revision: 1 })).data.seenRevision).toBe(1);
  const shown = first.store.record(text!.id) as Artifact;
  first.store.artifacts.change(shown, { revision: 1, text: 'White tiles.' }, { kind: 'model' });
  await act(first.url, { action: 'undo', revision: 2 });
  first.close();
  const second = start(options);
  const kept = await read<Artifact>(second.url, `/v1/artifacts/${text!.id}`);
  expect(kept.data).toMatchObject({ text: 'Grey tiles.', revision: 3, seenRevision: 1 });
});

test('a text of v0.15.0 lies on the workbench and stays there after a restart', async () => {
  const options = installation(filesOf('', 'gpt'));
  const db = new Database(join(options.home, 'state/runtime.sqlite'), { strict: true });
  const { id: session } = db.query('SELECT id FROM sessions').get() as { id: string };
  const [text] = JSON.parse(released('work.json')) as { id: string }[];
  db.query('INSERT INTO records(id,session_id,value) VALUES(?,?,?)').run(
    text!.id,
    session,
    JSON.stringify({ ...text, sessionId: session }),
  );
  db.close();
  const first = start(options);
  const post = async (url: string, path: string, body: object, method = 'POST') => {
    const response = await fetch(new URL(path, url), {
      method,
      headers: { Origin: new URL(url).origin, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(200);
    return (await response.json()) as CanvasResult;
  };
  await post(first.url, '/v1/settings/canvas', { enabled: true }, 'PUT');
  const command = { action: 'open', class: 'bench', ref: text!.id, x: 100, y: 200 };
  await post(first.url, '/v1/canvas/commands', command);
  first.close();
  const second = start(options);
  const kept = await read<CanvasResult>(second.url, '/v1/canvas?class=bench');
  expect(kept.items).toMatchObject([
    { ref: text!.id, views: [{ class: 'bench', x: 100, y: 200 }] },
  ]);
});

test('a database of v0.15.0 takes an order, which stays with its entry after a restart', async () => {
  const options = installation(filesOf('', 'gpt'));
  const first = start(options);
  const { decisions } = first.store.workspace;
  decisions.orders.setRecipients(options.cwd, 'agent-os', [{ name: 'website-main' }]);
  const user = { principal: 'user', name: 'user', user: true };
  const item = { ref: 'art_1', kind: 'artifact', title: 'Tile order' } as const;
  const order = decisions.orders.give(options.cwd, user, {
    to: 'website-main',
    text: 'Order it',
    items: [item],
  });
  first.close();
  const second = start(options);
  const { entries } = second.store.workspace.decisions.entries(
    options.cwd,
    {},
    { principal: 'agent-os' },
  );
  expect(entries).toMatchObject([{ seq: 1, kind: 'order', id: order.id, text: 'Order it' }]);
});

for (const provider of providers)
  for (const origin of origins)
    test(`a ${provider.adapter} installation ${origin.name} starts with its settings and conversation`, async () => {
      const options = installation(filesOf(origin.folder, provider.short));
      const paths = places(options);
      const before = contents(paths);
      // Doctor reads old files as the start will, and changes none.
      const warnings = await doctorWarnings(options);
      if (origin.old) for (const path of paths) expect(warnings).toContain(oldHint(path));
      expect(contents(paths)).toEqual(before);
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
      const rewrote = origin.old ? paths.map(rewroteHint) : [];
      expect([...said()].sort()).toEqual([...rewrote].sort());
      // No value of a file reaches the log.
      expect(said().join(' ')).not.toContain('websocket');
      expect(paths.map((path) => existsSync(copy(path)))).toEqual(paths.map(() => origin.old));
      if (origin.old) expect(contents(paths.map(copy))).toEqual(before);
      else expect(contents(paths)).toEqual(before);
      app.close();
      // A second start changes nothing more.
      const after = contents(paths);
      start(options).close();
      expect(contents(paths)).toEqual(after);
      expect(said()).toHaveLength(rewrote.length);
      expect(await doctorWarnings(options)).not.toContain(oldHint(paths[0]!));
    });

test('an imported working folder of v0.14.0 is rewritten and keeps its choices', () => {
  const options = installation({});
  const path = workspaceSettingsPath(options.home, options.cwd);
  const before = released('from-v0.14.0/workspace.gemini.toml');
  put(path, before);
  const said = hints();
  const app = start(options);
  const { profile } = app.config.values;
  expect(profile.live.adapters!['gemini-live']).toMatchObject({
    model: 'gemini-live-1',
    voice: 'Puck',
    maxCostUsd: 2,
  });
  expect([profile.summary?.enabled, profile.conversation_titles]).toEqual([false, false]);
  expect(said()).toContain(rewroteHint(path));
  expect(readFileSync(copy(path), 'utf8')).toBe(before);
  expect(readFileSync(path, 'utf8')).not.toContain('websocket');
});

test('the model that setup wrote before v0.14.0 is read as its successor', () => {
  const files = filesOf('from-v0.14.0/', 'gemini');
  const old = files['profiles/default/profile.toml'].replace('gemini-live-1', 'gemini-4-live');
  const options = installation({ ...files, 'profiles/default/profile.toml': old });
  start(options).close();
  expect(readFileSync(places(options)[0]!, 'utf8')).toContain('model = "gemini-live-1"');
});

test('with client delegation nothing changes, and the start says what the line limited', () => {
  const files = filesOf('from-v0.14.0/', 'gpt');
  const limited = files['profiles/default/profile.toml'].replace(
    'maxCostUsd = 3\n',
    'maxCostUsd = 3\ndelegation = "client"\n',
  );
  const options = installation({ ...files, 'profiles/default/profile.toml': limited });
  const paths = places(options);
  const before = contents(paths);
  expect(() => start(options)).toThrow(
    'delegation = "client" under [profile.live.adapters.gpt-live] (profile:global:default) limited what a call could do',
  );
  expect(contents(paths)).toEqual(before);
  expect(paths.filter((path) => existsSync(copy(path)))).toEqual([]);
});

test('a file that cannot be written stops the start and names its lines', () => {
  const options = installation(filesOf('from-v0.14.0/', 'gemini'));
  const paths = places(options);
  const before = contents(paths);
  chmodSync(paths[0]!, 0o400);
  expect(() => start(options)).toThrow(
    `${paths[0]} cannot be written. Make it writable, or change these lines yourself: line 13 (transport in [profile.live.adapters.gemini-live])`,
  );
  expect(contents(paths)).toEqual(before);
  expect(statSync(paths[0]!).mode & 0o777).toBe(0o400);
});

test('a link stays a link, the rights stay and an earlier copy is kept', () => {
  const options = installation(filesOf('from-v0.14.0/', 'gpt'));
  const [profile] = places(options) as [string];
  const managed = join(options.home, 'managed/profile.toml');
  put(managed, readFileSync(profile, 'utf8'));
  chmodSync(managed, 0o640);
  rmSync(profile);
  symlinkSync(managed, profile);
  put(copy(profile), 'kept');
  start(options).close();
  expect(lstatSync(profile).isSymbolicLink()).toBe(true);
  expect(readFileSync(managed, 'utf8')).toContain('enabled = false');
  expect(statSync(managed).mode & 0o777).toBe(0o640);
  expect(readFileSync(copy(profile), 'utf8')).toBe('kept');
  expect(readFileSync(`${profile}.v0.14.0.2.bak`, 'utf8')).toContain('adapter = "none"');
});

test('doctor says what a client delegation line limited', async () => {
  const lines =
    '[profile.live]\nadapter="gpt-live"\n[profile.live.adapters.gpt-live]\nresponsesModel="gpt-6-luna"\ndelegation="client"\n';
  const checks = await doctor(installation({ 'config.toml': `config_version=1\n${lines}` }));
  expect(checks.map(({ message }) => message).join('\n')).toContain(
    'Client delegation was removed',
  );
});

test('files of another profile are rewritten too, and never stop this start', () => {
  const files = filesOf('from-v0.14.0/', 'gpt');
  const other = files['profiles/default/profile.toml'];
  const options = installation({
    ...files,
    'profiles/open/profile.toml': other,
    'profiles/locked/profile.toml': other,
    'profiles/limited/profile.toml': other.replace(
      'maxCostUsd = 3\n',
      'maxCostUsd = 3\ndelegation = "client"\n',
    ),
    'profiles/inline/unlock.toml': 'profile.voice_agent_targets = { claude = true }\n',
    'profiles/unreadable/profile.toml': other,
  });
  const of = (name: string) => join(options.home, `profiles/${name}/profile.toml`);
  chmodSync(of('locked'), 0o400);
  chmodSync(of('unreadable'), 0o000);
  const said = hints();
  start(options).close();
  expect(readFileSync(of('open'), 'utf8')).toContain('enabled = false');
  expect(readFileSync(of('locked'), 'utf8')).toBe(other);
  expect(readFileSync(of('limited'), 'utf8')).toContain('adapter = "none"');
  expect(said().join('\n')).toContain(`${of('locked')} cannot be written`);
  expect(said().join('\n')).toContain('in a form that OVH cannot change safely');
  expect(said().join('\n')).toContain(`${of('unreadable')} cannot be read`);
});

/** Lines that only a hand wrote are no longer read, so they stop the start like any unknown line. */
test.each([
  ['[profile.player]\nstartupMs=1', 'unknown field profile.player.startupMs'],
  ['[profile.dispatcher]\nadapter="openai"', 'unknown field profile.dispatcher'],
  [
    '[profile.live]\nadapter="gpt-live"\n[profile.live.adapters.gpt-live]\nresponsesModel="gpt-6-luna"\ndelegation="client"',
    'Client delegation was removed',
  ],
  ['[profile.player]\nstartupMz=1', 'unknown field profile.player.startupMz'],
])('%s is a start error', (lines, message) => {
  expect(() => start(installation({ 'config.toml': `config_version=1\n${lines}\n` }))).toThrow(
    message,
  );
});
