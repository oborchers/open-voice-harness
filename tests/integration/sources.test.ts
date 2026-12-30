import { afterEach, expect, test } from 'bun:test';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  writeFileSync,
  rmSync,
  symlinkSync,
  realpathSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { applyTransition, previewTransition, trust, configuration } from '@ovh/server';
import { conversationId, taskText } from '@ovh/core';
import type {
  InstructionSettings,
  ModelTurn,
  SkillSettings,
  SkillSettingsInput,
  TranscriptToolEvent,
  TypedMessage,
} from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { skillCatalog, sourcePrompt } from '@ovh/tools';
import type { JsonValue } from '@ovh/core/contracts';
import { loadSources } from '../../packages/server/src/bootstrap/sources';
import { loadRules } from '../../packages/server/src/platform/source-loader';
import { sourceFile, skillResource } from '../../packages/server/src/platform/source-files';
import { client, geminiPeer, provider } from './live-tool-helper';
import { modelPeer } from './model-peer';
import { waitAgentTask } from './agent-wait';

const cleanup: (() => void)[] = [];
afterEach(() => {
  cleanup.reverse().forEach((fn) => fn());
  cleanup.length = 0;
});
function put(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
function workspace(extra = '') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-sources-')));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'global');
  const cwd = join(root, 'work');
  mkdirSync(cwd);
  mkdirSync(home);
  put(join(home, 'config.toml'), `config_version=1\n${extra}`);
  return { root, home, cwd, port: 0 };
}
function skill(
  root: string,
  name: string,
  description = 'Example capability',
  body = 'BODY_ONLY_ON_ACTIVATION',
) {
  const path = join(root, name, 'SKILL.md');
  put(path, `---\nname: ${name}\ndescription: ${description}\n---\n${body}`);
  return path;
}
function outcome(envelope: { text: string }) {
  return JSON.parse(envelope.text) as { status: string; result: JsonValue };
}
function selectedRules(opts: ReturnType<typeof workspace>) {
  const { levels } = loadRules(configuration(opts)).snapshot;
  return levels.flatMap(({ kind, file }) => (file ? [{ kind, ...file }] : []));
}
function launch(opts: ReturnType<typeof workspace>) {
  const runtime = start(opts);
  cleanup.push(() => runtime.close());
  return runtime;
}

test.each(['gpt-live', 'gemini-live'] as const)(
  'reloading rules preserves the active %s call and updates the next call and text model',
  async (adapter) => {
    const gpt = adapter === 'gpt-live';
    const opts = workspace(
      `[profile]
prompt="Test assistant"
[profile.live]
adapter="${adapter}"
[profile.live.adapters.${adapter}]
model="${gpt ? 'gpt-live-1.1' : 'gemini-live-1'}"
${gpt ? 'responsesModel="fixture"' : ''}`,
    );
    const oldRule = join(opts.cwd, 'CLAUDE.md');
    const newRule = join(opts.cwd, 'AGENTS.md');
    put(oldRule, 'PROJECT_BEFORE_RELOAD');
    skill(join(opts.cwd, '.agents/skills'), 'existing', 'EXISTING_SKILL');
    trust(opts);
    const peer = provider();
    const gemini = geminiPeer();
    const setups = () =>
      gpt
        ? peer.requests.filter((frame) => frame['type'] === 'session.start')
        : gemini.frames.filter(({ setup }) => setup);
    const turns: ModelTurn[] = [];
    const runtime = start(opts, {
      liveSockets: gpt ? peer.factory : gemini.factory,
      textModel: {
        turn(input) {
          turns.push(input);
          return Promise.resolve({ text: 'Finished', toolCalls: [], finish: 'stop' });
        },
      },
    });
    cleanup.push(() => runtime.close());
    const endpoint = new URL('/v1/settings/instructions', runtime.url);
    const read = async (method = 'GET') => {
      const response = await fetch(endpoint, { method });
      expect(response.status).toBe(200);
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      return (await response.json()) as InstructionSettings;
    };
    const selected = runtime.store.events(0)[0]!.sessionId;
    const first = await client(runtime.url, cleanup);
    expect(JSON.stringify(setups())).toContain('PROJECT_BEFORE_RELOAD');
    put(newRule, 'PROJECT_AFTER_RELOAD');
    skill(join(opts.cwd, '.agents/skills'), 'new', 'NEW_SKILL');
    const before = await read();
    expect(before.next.levels.find(({ kind }) => kind === 'project-rule')?.file).toEqual({
      path: './CLAUDE.md',
      loaded: true,
    });
    const after = await read('POST');
    expect(after.active).toEqual(before.next);
    expect(Date.parse(after.next.loadedAt)).toBeGreaterThanOrEqual(
      Date.parse(before.next.loadedAt),
    );
    expect(after.next.levels.find(({ kind }) => kind === 'project-rule')).toMatchObject({
      file: { path: './AGENTS.md', loaded: true },
      shadowed: ['./CLAUDE.md'],
    });
    expect(JSON.stringify(after)).not.toMatch(/PROJECT_(?:BEFORE|AFTER)_RELOAD|NEW_SKILL/);
    expect(first.ws.readyState).toBe(WebSocket.OPEN);
    expect(setups()).toHaveLength(1);
    expect(turns).toHaveLength(0);
    first.ws.send(JSON.stringify({ type: 'finish' }));
    await first.closed;
    expect(await read()).toMatchObject({ active: null, next: after.next });
    const second = await client(runtime.url, cleanup);
    const last = JSON.stringify(setups().at(-1));
    expect(setups()).toHaveLength(2);
    expect(last).toContain('PROJECT_AFTER_RELOAD');
    expect(last).toContain('EXISTING_SKILL');
    expect(last).not.toMatch(/PROJECT_BEFORE_RELOAD|NEW_SKILL/);
    second.ws.send(JSON.stringify({ type: 'finish' }));
    await second.closed;
    const message = await fetch(
      new URL(`/v1/conversations/${conversationId(selected)}/messages`, runtime.url),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'after-rule-reload' },
        body: JSON.stringify({ text: 'Use the current rules' }),
      },
    );
    expect(message.status).toBe(200);
    expect(((await message.json()) as TypedMessage).conversationId).toBe(conversationId(selected));
    expect(turns).toHaveLength(1);
    expect(turns[0]?.instructions).toContain('PROJECT_AFTER_RELOAD');
    expect(turns[0]?.instructions).not.toContain('PROJECT_BEFORE_RELOAD');
    expect(readFileSync(oldRule, 'utf8')).toBe('PROJECT_BEFORE_RELOAD');
    expect(readFileSync(newRule, 'utf8')).toBe('PROJECT_AFTER_RELOAD');
  },
);

test('a new call reads changed rule files without a reload', async () => {
  const opts = workspace(
    `[profile]
prompt="Test assistant"
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
responsesModel="fixture"`,
  );
  const rule = join(opts.cwd, 'AGENTS.md');
  put(rule, 'RULE_AT_SERVER_START');
  trust(opts);
  const peer = provider();
  const setups = () => peer.requests.filter((frame) => frame['type'] === 'session.start');
  const runtime = start(opts, { liveSockets: peer.factory });
  cleanup.push(() => runtime.close());
  put(rule, 'RULE_OF_FIRST_CALL');
  const first = await client(runtime.url, cleanup);
  expect(JSON.stringify(setups().at(-1))).toContain('RULE_OF_FIRST_CALL');
  expect(JSON.stringify(setups().at(-1))).not.toContain('RULE_AT_SERVER_START');
  put(rule, 'RULE_OF_SECOND_CALL');
  const settings = await fetch(new URL('/v1/settings/instructions', runtime.url));
  const { active, next } = (await settings.json()) as InstructionSettings;
  expect(active).toEqual(next);
  first.ws.send(JSON.stringify({ type: 'finish' }));
  await first.closed;
  await client(runtime.url, cleanup);
  expect(setups()).toHaveLength(2);
  expect(JSON.stringify(setups().at(-1))).toContain('RULE_OF_SECOND_CALL');
});

test('builtin tasks retain the rules accepted for running and queued work across reload', async () => {
  const release = Promise.withResolvers<void>();
  const peer = modelPeer(
    'openai-compatible',
    'sequence',
    { name: 'skills_list', input: { offset: 0 } },
    (requestNumber) => (requestNumber === 1 ? release.promise : Promise.resolve()),
  );
  cleanup.push(() => {
    release.resolve();
    peer.close();
  });
  const opts = workspace(
    `[profile.agents.worker]
backend="builtin"
prompt="BUILTIN_AGENT_PROMPT"
maxConcurrentTasks=1
[profile.agents.worker.model]
adapter="openai-compatible"
model="fixture"
base_url="${peer.url}"`,
  );
  put(join(opts.cwd, 'CLAUDE.md'), 'ORIGINAL_BUILTIN_RULE');
  trust(opts);
  const runtime = launch(opts);
  const submit = (name: string) => runtime.agents.submit('worker', taskText(name), name).taskId;
  const running = submit('Running');
  await peer.ready;
  const queued = submit('Queued');
  await waitAgentTask(runtime.store, queued, 'queued');
  put(join(opts.cwd, 'AGENTS.md'), 'RELOADED_BUILTIN_RULE');
  const response = await fetch(new URL('/v1/settings/instructions', runtime.url), {
    method: 'POST',
  });
  expect(response.status).toBe(200);
  const fresh = submit('After reload');
  await waitAgentTask(runtime.store, fresh, 'queued');
  expect(peer.requests).toHaveLength(1);
  release.resolve();
  await Promise.all(
    [running, queued, fresh].map((id) => waitAgentTask(runtime.store, id, 'completed')),
  );
  const systems = peer.requests.map(
    ({ body }) =>
      (body['messages'] as { role: string; content: string }[]).find(
        ({ role }) => role === 'system',
      )?.content,
  );
  expect(systems).toHaveLength(4);
  expect(systems[3]).toContain('RELOADED_BUILTIN_RULE');
  expect(systems[3]).not.toContain('ORIGINAL_BUILTIN_RULE');
  for (const system of systems.slice(0, 3)) {
    expect(system).toContain('ORIGINAL_BUILTIN_RULE');
    expect(system).not.toContain('RELOADED_BUILTIN_RULE');
  }
  for (const system of systems) expect(system).toContain('BUILTIN_AGENT_PROMPT');
});

test('a builtin task cannot read the previous rules through the Live instruction tool', async () => {
  const reader = 'read_live_instructions';
  const peer = modelPeer('openai-compatible', 'sequence', {
    name: reader,
    input: { source: 1, offset: 0 },
  });
  cleanup.push(() => peer.close());
  const opts = workspace(
    `[profile.agents.worker]
backend="builtin"
[profile.agents.worker.model]
adapter="openai-compatible"
model="fixture"
base_url="${peer.url}"`,
  );
  put(join(opts.home, 'CLAUDE.md'), 'ORIGINAL_LIVE_RULE');
  const runtime = launch(opts);
  put(join(opts.home, 'AGENTS.md'), 'NEW_BUILTIN_RULE');
  const reload = await fetch(new URL('/v1/settings/instructions', runtime.url), { method: 'POST' });
  expect(reload.status).toBe(200);
  const { taskId } = runtime.agents.submit('worker', taskText('Check the rules'), 'check-rules');
  await Promise.race(
    ['failed', 'completed'].map((state) => waitAgentTask(runtime.store, taskId, state)),
  );
  expect(JSON.stringify(peer.requests.map(({ body }) => body['messages']))).not.toContain(
    'ORIGINAL_LIVE_RULE',
  );
  expect(peer.requests).toHaveLength(1);
  expect(JSON.stringify(peer.requests[0]!.body['messages'])).toContain('NEW_BUILTIN_RULE');
  expect(JSON.stringify(peer.requests[0]!.body['tools'])).not.toContain(reader);
  expect(runtime.agents.result(taskId)).toMatchObject({ state: 'failed' });
});

test('rules use OVH global and trusted project conventions, excluding foreign globals', () => {
  const opts = workspace();
  put(join(opts.home, 'AGENTS.md'), 'GLOBAL');
  put(join(opts.home, 'extra.md'), 'NONSTANDARD_RULE');
  put(join(opts.root, '.claude/CLAUDE.md'), 'FOREIGN_GLOBAL');
  put(join(opts.root, '.codex/AGENTS.md'), 'FOREIGN_CODEX_GLOBAL');
  put(join(opts.root, '.config/opencode/AGENTS.md'), 'FOREIGN_OPENCODE_GLOBAL');
  put(join(opts.cwd, 'AGENTS.md'), 'PROJECT');
  put(join(opts.cwd, 'CLAUDE.md'), 'CLAUDE');
  put(join(opts.cwd, '.claude/CLAUDE.md'), 'LOCAL_CLAUDE');
  put(join(opts.root, 'AGENTS.md'), 'FORBIDDEN_ANCESTOR');
  trust(opts);
  const { sources, prompt } = loadSources(configuration(opts), []);
  expect(sources.instructions.map((rule) => rule.text)).toEqual(['GLOBAL', 'PROJECT']);
  expect(prompt).not.toContain('FORBIDDEN_ANCESTOR');
  expect(prompt).not.toContain('FOREIGN_');
  expect(prompt).not.toContain('NONSTANDARD_RULE');
  expect(sources.origins[`instructions.${opts.cwd}/AGENTS.md`]).toBe('project');
});
const ruleNames = ['AGENTS.override.md', 'AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md'];
test.each(ruleNames)('selects %s first in both the OVH home and trusted project', (first) => {
  const opts = workspace();
  const present = ruleNames.slice(ruleNames.indexOf(first));
  for (const name of present) {
    put(join(opts.home, name), `global ${name}`);
    put(join(opts.cwd, name), `project ${name}`);
  }
  trust(opts);
  const { sources } = loadSources(configuration(opts), []);
  expect(sources.instructions).toEqual([
    { path: join(opts.home, first), text: `global ${first}`, source: 'global', trusted: true },
    { path: join(opts.cwd, first), text: `project ${first}`, source: 'project', trusted: true },
  ]);
  expect(selectedRules(opts)).toEqual([
    { path: `~/global/${first}`, kind: 'global-rule', loaded: true },
    { path: `./${first}`, kind: 'project-rule', loaded: true },
  ]);
  expect(sources.diagnostics).toEqual([]);
  for (const name of present) {
    expect(readFileSync(join(opts.home, name), 'utf8')).toBe(`global ${name}`);
    expect(readFileSync(join(opts.cwd, name), 'utf8')).toBe(`project ${name}`);
  }
});
test('missing rules leave the level empty without diagnostics', () => {
  const opts = workspace();
  put(join(opts.cwd, '.claude'), 'A regular file at the optional directory path');
  trust(opts);
  const { sources } = loadSources(configuration(opts), []);
  expect(sources.instructions).toEqual([]);
  expect(sources.diagnostics).toEqual([]);
  expect(selectedRules(opts)).toEqual([]);
});
test('selected rule links are read in place and broken links do not fall back', () => {
  const opts = workspace();
  const missing = join(opts.root, 'missing.md');
  const shared = join(opts.root, 'shared.md');
  put(shared, 'Shared rule');
  const global = join(opts.home, 'AGENTS.override.md');
  const project = join(opts.cwd, 'AGENTS.md');
  symlinkSync(missing, global);
  symlinkSync(shared, project);
  put(join(opts.home, 'CLAUDE.md'), 'Global fallback');
  put(join(opts.cwd, 'CLAUDE.md'), 'Project fallback');
  trust(opts);
  const { sources } = loadSources(configuration(opts), []);
  expect(sources.instructions).toEqual([
    { path: project, text: 'Shared rule', source: 'project', trusted: true },
  ]);
  expect(sources.diagnostics).toEqual([expect.stringContaining(`${global}: `)]);
  expect(selectedRules(opts)).toEqual([
    { path: '~/global/AGENTS.override.md', kind: 'global-rule', loaded: false },
    { path: './AGENTS.md', kind: 'project-rule', loaded: true },
  ]);
  expect(readlinkSync(global)).toBe(missing);
  expect(readlinkSync(project)).toBe(shared);
  expect(readFileSync(shared, 'utf8')).toBe('Shared rule');
});

test('the folder snapshot explains unreadable winners and excludes untrusted rules on reload', async () => {
  const opts = workspace();
  const broken = join(opts.home, 'AGENTS.override.md');
  symlinkSync(join(opts.root, 'missing.md'), broken);
  put(join(opts.home, 'CLAUDE.md'), 'GLOBAL_FALLBACK');
  put(join(opts.cwd, 'AGENTS.md'), 'UNTRUSTED_PROJECT');
  const runtime = launch(opts);
  const endpoint = new URL('/v1/settings/instructions', runtime.url);
  const response = await fetch(endpoint, { method: 'POST' });
  expect(await response.json()).toMatchObject({
    active: null,
    projectTrusted: false,
    next: {
      levels: [
        {
          kind: 'global-rule',
          folder: '~/global',
          file: { path: '~/global/AGENTS.override.md', loaded: false },
          shadowed: ['~/global/CLAUDE.md'],
        },
      ],
    },
  });
  expect(runtime.sources.instructions).toEqual([]);
  expect(readlinkSync(broken)).toBe(join(opts.root, 'missing.md'));
});
test('untrusted project configuration, rules, hooks and skills are ignored; explicit reads stay external', async () => {
  const opts = workspace();
  put(join(opts.cwd, 'AGENTS.md'), 'UNTRUSTED_RULE');
  put(join(opts.cwd, '.ovh/config.toml'), 'invalid untrusted configuration');
  put(join(opts.cwd, '.ovh/hooks.toml'), 'invalid untrusted hooks');
  skill(join(opts.cwd, '.ovh/skills'), 'untrusted');
  const runtime = launch(opts);
  expect(runtime.sources.instructions).toEqual([]);
  expect(runtime.sources.skills).toEqual([]);
  const output = await runtime.tools.invoke('read', { path: 'AGENTS.md', offset: 0, limit: 128 });
  expect(output.source).toBe(`file:${opts.cwd}/AGENTS.md`);
  expect(outcome(output).result).toMatchObject({ text: 'UNTRUSTED_RULE' });
  expect(runtime.store.events(0).some((event) => event.type === 'external.input')).toBe(true);
});

const nativeSkillRoots = [
  ['pi', '.pi/agent/skills', '.pi/skills'],
  ['codex', '.codex/skills', '.codex/skills'],
  ['claude', '.claude/skills', '.claude/skills'],
  ['opencode', '.config/opencode/skills', '.opencode/skills'],
] as const;

function installNativeSkills(opts: ReturnType<typeof workspace>) {
  for (const [source, global, project] of nativeSkillRoots) {
    skill(join(opts.root, global), `${source}-global`);
    skill(join(opts.cwd, project), `${source}-project`);
  }
}

test('empty configuration discovers only shared and OVH skills', () => {
  const opts = workspace();
  installNativeSkills(opts);
  skill(join(opts.root, '.agents/skills'), 'shared-global');
  skill(join(opts.home, 'skills'), 'ovh-global');
  skill(join(opts.cwd, '.agents/skills'), 'shared-project');
  skill(join(opts.cwd, '.ovh/skills'), 'ovh-project');
  trust(opts);
  const { sources, prompt } = loadSources(configuration(opts), []);
  expect(sources.skills.map(({ name }) => name)).toEqual([
    'shared-global',
    'ovh-global',
    'shared-project',
    'ovh-project',
  ]);
  expect(prompt).not.toContain('BODY_ONLY_ON_ACTIVATION');
});

test('native skill selection leaves rules, agent definitions and MCP servers independent', () => {
  const opts = workspace();
  put(join(opts.cwd, 'AGENTS.md'), 'SELECTED_RULE');
  put(join(opts.cwd, '.claude/CLAUDE.md'), 'LOWER_PRIORITY_RULE');
  put(
    join(opts.cwd, '.claude/agents/reader.md'),
    '---\nname: reader\ndescription: Read the source\n---\n',
  );
  put(
    join(opts.home, 'mcp.toml'),
    'config_version=1\n[servers.demo]\ntransport="stdio"\ncommand="fixture"',
  );
  skill(join(opts.cwd, '.pi/skills'), 'project-pi');
  trust(opts);
  const { sources: before } = loadSources(configuration(opts), []);
  put(
    join(opts.cwd, '.ovh/config.toml'),
    'config_version=1\n[profile.sources]\nskill_sources=["pi"]',
  );
  const { sources: after } = loadSources(configuration(opts), []);
  expect(before.skills).toEqual([]);
  expect(after.skills.map(({ name }) => name)).toEqual(['project-pi']);
  expect(after.instructions.map(({ text }) => text)).toEqual(['SELECTED_RULE']);
  expect(after.instructions).toEqual(before.instructions);
  expect(after.agentDefinitions?.map(({ name }) => name)).toEqual(['reader']);
  expect(after.agentDefinitions).toEqual(before.agentDefinitions);
  expect(after.mcpServers.map(({ name }) => name)).toEqual(['demo']);
  expect(after.mcpServers).toEqual(before.mcpServers);
});

test.each(nativeSkillRoots.map(([source]) => source))(
  '%s skills require opt-in and project trust',
  (source) => {
    const opts = workspace(`[profile.sources]\nskill_sources=["${source}"]`);
    installNativeSkills(opts);
    skill(join(opts.root, '.pi/skills'), 'outside-project');
    let loaded = loadSources(configuration(opts), []);
    expect(loaded.sources.skills.map(({ name }) => name)).toEqual([`${source}-global`]);
    trust(opts);
    loaded = loadSources(configuration(opts), []);
    expect(loaded.sources.skills.map(({ name }) => name)).toEqual([
      `${source}-global`,
      `${source}-project`,
    ]);
  },
);

test('selected Pi skills resolve aliases once and load the winning project skill', async () => {
  const opts = workspace('[profile.sources]\nskill_sources=["pi"]');
  const global = skill(join(opts.root, '.pi/agent/skills'), 'example', 'Global Pi', 'GLOBAL_BODY');
  const project = skill(join(opts.cwd, '.pi/skills'), 'example', 'Project Pi', 'PROJECT_BODY');
  const original = join(opts.root, 'store/linked.md');
  put(original, '---\nname: linked\ndescription: Linked skill\n---\nLINKED_BODY');
  for (const root of [join(opts.root, '.pi/agent/skills'), join(opts.cwd, '.agents/skills')]) {
    const link = join(root, 'linked/SKILL.md');
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(original, link);
  }
  trust(opts);
  const { sources, prompt } = loadSources(configuration(opts), []);
  expect(sources.skills.map(({ name, path }) => ({ name, path }))).toEqual([
    { name: 'example', path: project },
    { name: 'linked', path: original },
  ]);
  expect(sources.origins['skills.example']).toBe('project');
  expect(prompt).toContain('Project Pi');
  expect(prompt).not.toMatch(/Global Pi|GLOBAL_BODY|PROJECT_BODY|LINKED_BODY/);

  const runtime = launch(opts);
  const response = await fetch(new URL('/v1/settings/instructions', runtime.url));
  expect(((await response.json()) as InstructionSettings).skills).toEqual([
    { path: './.pi/skills/example/SKILL.md', kind: 'skill', loaded: true },
    { path: './.agents/skills/linked/SKILL.md', kind: 'skill', loaded: true },
  ]);
  const loaded = await runtime.tools.invoke('skill_load', { name: 'example', resource: null });
  expect(outcome(loaded).result).toEqual({
    path: project,
    text: readFileSync(project, 'utf8'),
    trusted: true,
  });
  const linked = await runtime.tools.invoke('skill_load', { name: 'linked', resource: null });
  expect(outcome(linked).result).toEqual({
    path: original,
    text: readFileSync(original, 'utf8'),
    trusted: true,
  });
  expect(readFileSync(global, 'utf8')).toContain('GLOBAL_BODY');
  expect(readFileSync(original, 'utf8')).toContain('LINKED_BODY');
});

test('same skill name uses last trusted layer, allowlist selects, and only metadata reaches prompt or list', async () => {
  const opts = workspace(
    '[profile]\nskills=["example"]\n[profile.sources]\nskill_sources=["pi"]\nskill_paths=["extra"]',
  );
  skill(join(opts.home, 'skills'), 'example', 'Global description');
  skill(join(opts.cwd, '.pi/skills'), 'example', 'Pi description');
  skill(join(opts.cwd, '.pi/skills'), 'excluded-pi');
  skill(join(opts.cwd, '.ovh/skills'), 'example', 'Project description');
  skill(join(opts.home, 'extra'), 'example', 'Profile description');
  skill(join(opts.home, 'extra'), 'excluded');
  trust(opts);
  const loaded = loadSources(configuration(opts), []);
  expect(loaded.sources.skills).toHaveLength(1);
  expect(loaded.sources.skills[0]?.description).toBe('Profile description');
  expect(loaded.sources.origins['skills.example']).toBe('profile');
  expect(loaded.prompt).not.toContain('BODY_ONLY_ON_ACTIVATION');
  const runtime = launch(opts);
  const list = await runtime.tools.invoke('skills_list', { query: 'example' });
  expect(list.text).toContain('Profile description');
  expect(list.text).not.toContain('BODY_ONLY_ON_ACTIVATION');
  const listed = outcome(list).result as { skills: unknown[] };
  expect(listed.skills).toEqual([{ name: 'example', description: 'Profile description' }]);
  expect(loaded.prompt).not.toContain(opts.home);
  const body = await runtime.tools.invoke('skill_load', { name: 'example', resource: null });
  expect(body.source).toBe('tool:skill_load');
  expect(body.text).toContain('BODY_ONLY_ON_ACTIVATION');
  expect(outcome(body).result).toMatchObject({ trusted: true });
  expect(
    outcome(await runtime.tools.invoke('skill_load', { name: 'absent', resource: null })).status,
  ).toBe('failed');
});
test('malformed SKILL.md is diagnosed, YAML block metadata works, and installed symlink skills load', () => {
  const opts = workspace();
  const root = join(opts.home, 'skills');
  skill(root, 'good', '>\n  This is a folded\n  description.');
  const invalid = [
    'no header',
    '---\n[]\n---\nbody',
    '---\nname: bad\n---',
    '---\nname: [bad]\ndescription: bad\n---',
    '---\nname: bad\ndescription: []\n---',
    '---\nname: bad\nname: bad\ndescription: bad\n---',
    '---\nname: other\ndescription: mismatch\n---',
    `---\nname: bad\ndescription: ${'x'.repeat(1025)}\n---`,
  ];
  invalid.forEach((text, index) => put(join(root, `bad-${index}`, 'SKILL.md'), text));
  put(join(root, 'ignored.txt'), 'not a directory');
  mkdirSync(join(root, 'empty'));
  const outside = join(opts.root, 'outside');
  skill(outside, 'escape');
  symlinkSync(join(outside, 'escape'), join(root, 'escape'));
  const { sources } = loadSources(configuration(opts), []);
  expect(sources.skills.map((entry) => entry.name)).toEqual(['escape', 'good']);
  expect(sources.skills.find((entry) => entry.name === 'good')?.description).toBe(
    'This is a folded description.',
  );
  expect(sources.diagnostics).toHaveLength(invalid.length);
});
test('trusted rules and skill metadata are included in full', () => {
  const opts = workspace('');
  const rules = 'ä'.repeat(35000);
  put(join(opts.home, 'AGENTS.md'), rules);
  put(join(opts.cwd, 'AGENTS.md'), 'NEXT');
  trust(opts);
  const { sources, prompt } = loadSources(configuration(opts), []);
  expect(sources.instructions.map(({ text }) => text)).toEqual([rules, 'NEXT']);
  expect(prompt).toContain(rules);
  expect(prompt).toContain('NEXT');
  const catalogSources = {
    ...sources,
    skills: Array.from({ length: 10 }, (_, index) => ({
      name: `skill-${index}`,
      path: `/skills/${index}`,
      source: 'global',
      description: 'description',
    })),
  };
  catalogSources.skills[0]!.description = 'x'.repeat(1024);
  const catalog = skillCatalog(catalogSources);
  expect(catalog.skills).toHaveLength(10);
  expect(catalog.skills[0]!.description).toBe(`${'x'.repeat(79)}…`);
  expect(JSON.stringify(catalog)).not.toContain('/skills/');
  expect(
    sourcePrompt({
      origins: {},
      skills: [],
      hooks: [],
      mcpServers: [],
      instructions: [{ path: 'bad', text: 'UNTRUSTED', trusted: false, source: 'external' }],
    }),
  ).not.toContain('UNTRUSTED');
});
test('skill resources and bodies are complete, resource trust is external, and escapes fail', async () => {
  const opts = workspace('');
  const body = 'x'.repeat(21000);
  const path = skill(join(opts.home, 'skills'), 'example', 'Resource reader', body);
  put(join(dirname(path), 'references/info.md'), 'RESOURCE');
  put(join(opts.root, 'outside.md'), 'OUTSIDE');
  symlinkSync(join(opts.root, 'outside.md'), join(dirname(path), 'escape.md'));
  const runtime = launch(opts);
  const loaded = outcome(
    await runtime.tools.invoke('skill_load', { name: 'example', resource: null }),
  );
  expect((loaded.result as { text: string }).text).toContain(body);
  const resource = await runtime.tools.invoke('skill_load', {
    name: 'example',
    resource: 'references/info.md',
  });
  expect(outcome(resource).result).toMatchObject({ text: 'RESOURCE', trusted: false });
  for (const resource of [
    '../outside.md',
    'references/../../outside.md',
    '..\\outside.md',
    '/etc/hosts',
    'escape.md',
    'missing',
  ]) {
    expect(
      outcome(await runtime.tools.invoke('skill_load', { name: 'example', resource })).status,
    ).toBe('failed');
  }
  expect(() => skillResource(path, '../x')).toThrow('directory');
  expect(() => sourceFile(path, 256)).toThrow('Source exceeds 256 bytes');
  expect(() => sourceFile(dirname(path), 256)).toThrow('regular');
});
test('explicit skill paths resolve relative to the owning global or project profile', () => {
  const opts = workspace('default_profile="custom"');
  put(
    join(opts.home, 'profiles/custom/profile.toml'),
    'config_version=1\n[profile.sources]\nskill_paths=["skills"]',
  );
  skill(join(opts.home, 'profiles/custom/skills'), 'custom');
  expect(loadSources(configuration(opts), []).sources.skills[0]?.name).toBe('custom');
  trust(opts);
  put(
    join(opts.cwd, '.ovh/profiles/custom/profile.toml'),
    'config_version=1\n[profile.sources]\nskill_paths=["skills"]',
  );
  skill(join(opts.cwd, '.ovh/profiles/custom/skills'), 'project-custom');
  expect(loadSources(configuration(opts), []).sources.skills[0]?.name).toBe('project-custom');
});
test('skills_list searches full descriptions and pages the names without a query', async () => {
  const opts = workspace();
  const root = join(opts.home, 'skills');
  const late = 'Works on a shared sheet. It keeps every row. Use when someone asks who owes whom.';
  skill(root, 'shared-ledger', late);
  for (let index = 0; index < 108; index++)
    skill(root, `filler-${String(index).padStart(3, '0')}`, 'Waters the plants of a balcony.');
  const runtime = launch(opts);
  const list = async (input: Record<string, unknown>) =>
    outcome(await runtime.tools.invoke('skills_list', input as JsonValue)).result;
  expect(await list({ query: 'who owes whom' })).toEqual({
    total: 1,
    skills: [{ name: 'shared-ledger', description: late }],
    nextOffset: null,
  });
  const first = (await list({})) as { names: string[]; nextOffset: number; total: number };
  expect(first).toMatchObject({ total: 109, nextOffset: 100 });
  expect(first.names).toHaveLength(100);
  expect(first.names[0]).toBe('filler-000');
  const rest = (await list({ offset: first.nextOffset })) as { names: string[] };
  expect(rest).toMatchObject({ nextOffset: null });
  expect(rest.names.at(-1)).toBe('shared-ledger');
  expect(await list({ query: 'balcony', offset: 5 })).toMatchObject({
    total: 108,
    nextOffset: 10,
    skills: [{ name: 'filler-005' }, {}, {}, {}, { name: 'filler-009' }],
  });
  expect(await list({ query: 'zeppelin' })).toMatchObject({
    total: 0,
    skills: [],
    next: expect.stringContaining('omit query') as string,
  });
});
test('skill tools share pre_tool denial and profile tool selection', async () => {
  const opts = workspace();
  skill(join(opts.home, 'skills'), 'example');
  put(join(opts.home, 'hooks.toml'), 'config_version=1\n[[pre_tool]]\ncommand="false"');
  const runtime = launch(opts);
  expect(
    outcome(await runtime.tools.invoke('skill_load', { name: 'example', resource: null })).status,
  ).toBe('denied');
  expect(outcome(await runtime.tools.invoke('skills_list', { offset: 0 })).status).toBe('denied');
  expect(
    runtime.store.events(0).filter((entry) => entry.type === 'external.input').length,
  ).toBeGreaterThan(1);
  const disabled = workspace('[profile.tools]\nenabled=[]');
  expect(launch(disabled).tools.definitions()).toEqual([]);
});

test('startup logs malformed and dangling sources', () => {
  const opts = workspace('[profile.sources]\nskill_paths=["not-a-root"]');
  put(join(opts.home, 'not-a-root'), 'regular file');
  put(join(opts.home, 'AGENTS.md'), 'x'.repeat(500));
  const skills = join(opts.home, 'skills');
  mkdirSync(join(skills, 'missing'), { recursive: true });
  symlinkSync(join(opts.root, 'does-not-exist'), join(skills, 'dangling'));
  put(join(skills, 'bad/SKILL.md'), 'broken');
  skill(skills, 'oversized', 'x'.repeat(1024));
  const runtime = launch(opts);
  const events = runtime.store.events(0).filter((event) => event.type === 'sources.diagnostic');
  const text = JSON.stringify(events);
  for (const fragment of ['not-a-root', 'dangling', 'bad/SKILL.md'])
    expect(text).toContain(fragment);
  expect(events).toHaveLength(runtime.sources.diagnostics!.length);
});

test('browser instruction settings report the runtime snapshot and omit source contents', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ovh-rule-files-')));
  const home = join(root, 'private-home', 'home');
  const cwd = join(root, 'project');
  const global = join(home, 'AGENTS.md');
  const invalid = join(cwd, 'AGENTS.override.md');
  const skill = join(root, 'private-install/example/SKILL.md');
  const installed = join(cwd, '.ovh/skills/example');
  const hidden = join(home, 'skills/filtered/SKILL.md');
  const external = join(root, 'external-skills');
  for (const dir of [home, invalid, dirname(skill), dirname(installed), dirname(hidden)])
    mkdirSync(dir, { recursive: true });
  writeFileSync(global, 'Global rule contents');
  writeFileSync(join(cwd, 'AGENTS.md'), 'Replaced project rule');
  writeFileSync(join(cwd, 'CLAUDE.md'), 'Fallback project rule');
  writeFileSync(skill, '---\nname: example\ndescription: Skill description\n---\nSkill contents');
  symlinkSync(dirname(skill), installed, 'dir');
  writeFileSync(hidden, '---\nname: filtered\ndescription: Filtered skill\n---\n');
  put(
    join(external, 'detached/SKILL.md'),
    '---\nname: detached\ndescription: Explicit skill path\n---\n',
  );
  writeFileSync(
    join(home, 'config.toml'),
    `config_version=1\ntrusted_folders=[${JSON.stringify(realpathSync(cwd))}]\n[profile]\nskills=["example","detached"]\n[profile.sources]\nskill_paths=[${JSON.stringify(external)}]\n[profile.live]\nadapter="fake"\n`,
  );
  const runtime = start({ home, cwd, port: 0 });
  try {
    expect(runtime.sources.instructions.map(({ text }) => text)).toEqual(['Global rule contents']);
    const diagnostics = runtime.store.events(0).filter(({ type }) => type === 'sources.diagnostic');
    expect(JSON.stringify(diagnostics)).toContain(
      `${invalid}: Error: Source must be a regular file`,
    );
    put(join(home, 'AGENTS.override.md'), 'Higher priority after start');
    const response = await fetch(new URL('/v1/settings/instructions', runtime.url));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const body = await response.text();
    expect(body).not.toMatch(/rule contents|Skill contents|private-home|private-install/);
    expect(JSON.parse(body)).toMatchObject({
      next: {
        levels: [
          { kind: 'global-rule', file: { path: '~/home/AGENTS.md', loaded: true } },
          { kind: 'project-rule', file: { path: './AGENTS.override.md', loaded: false } },
        ],
      },
      skills: [
        { path: './.ovh/skills/example/SKILL.md', kind: 'skill', loaded: true },
        { path: '…/detached/SKILL.md', kind: 'skill', loaded: true },
      ],
    });
  } finally {
    runtime.close();
    rmSync(root, { force: true, recursive: true });
  }
});

async function readSkills(url: string, method = 'GET', input?: SkillSettingsInput) {
  const response = await skillRequest(url, method, input);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  return (await response.json()) as SkillSettings;
}

function skillRequest(url: string, method: string, input?: SkillSettingsInput) {
  const endpoint = new URL('/v1/settings/skills', url);
  return fetch(endpoint, {
    method,
    headers: { Origin: endpoint.origin, ...(input && { 'Content-Type': 'application/json' }) },
    ...(input && { body: JSON.stringify(input) }),
  });
}

function selectedSkills(snapshot: SkillSettings['next']) {
  return snapshot.entries.filter(({ status }) => status === 'selected');
}

test('skill reload follows a replaced alias and promotes the next source without reloading rules', async () => {
  const opts = workspace();
  trust(opts);
  const shared = join(opts.cwd, '.agents/skills/report/SKILL.md');
  const pi = skill(join(opts.cwd, '.pi/skills'), 'report', 'Pi description', 'PI_BODY');
  const old = skill(join(opts.root, 'old'), 'report', 'Old description', 'OLD_BODY');
  const current = skill(join(opts.root, 'current'), 'report', 'New description', 'NEW_BODY');
  const alias = join(opts.home, 'skills/report/SKILL.md');
  put(join(opts.cwd, 'CLAUDE.md'), 'ORIGINAL_RULE');
  for (const link of [alias, shared]) {
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(old, link);
  }
  const app = launch(opts);
  const load = async (name = 'report') =>
    outcome(await app.tools.invoke('skill_load', { name, resource: null }));
  const before = (await readSkills(app.url)).next;
  expect(before.entries.map(({ resolvedPath }) => resolvedPath)).toEqual([old]);
  const enabled = await readSkills(app.url, 'PUT', { scope: 'global', skill_sources: ['pi'] });
  expect(enabled.next.entries.map(({ resolvedPath }) => resolvedPath)).toEqual([old, pi]);
  expect(enabled.next.entries.find(({ resolvedPath }) => resolvedPath === pi)?.status).toBe(
    'shadowed',
  );
  expect(selectedSkills(enabled.next)).toMatchObject([
    {
      description: 'Old description',
      resolvedPath: old,
      installedPath: './.agents/skills/report/SKILL.md',
    },
  ]);
  rmSync(alias);
  rmSync(shared);
  symlinkSync(current, shared);
  put(join(opts.cwd, 'AGENTS.md'), 'UNRELOADED_RULE');
  const added = skill(join(opts.cwd, '.agents/skills'), 'new', 'New local skill');
  expect((await load('new')).status).toBe('failed');
  expect((await load()).result).toMatchObject({ path: old, text: readFileSync(old, 'utf8') });
  const updated = await readSkills(app.url, 'POST');
  expect(selectedSkills(updated.next)).toMatchObject([
    { name: 'new', description: 'New local skill' },
    { name: 'report', description: 'New description', resolvedPath: current },
  ]);
  expect(updated.next.entries.find(({ resolvedPath }) => resolvedPath === pi)?.status).toBe(
    'shadowed',
  );
  expect(JSON.stringify(updated)).not.toMatch(/_BODY|UNRELOADED_RULE/);
  expect((await load('new')).result).toMatchObject({
    path: added,
    text: readFileSync(added, 'utf8'),
  });
  expect((await load()).result).toMatchObject({
    path: current,
    text: readFileSync(current, 'utf8'),
  });
  expect(app.sources.instructions.map(({ text }) => text)).toContain('ORIGINAL_RULE');
  rmSync(shared);
  await readSkills(app.url, 'POST');
  expect((await load()).result).toMatchObject({ path: pi, text: readFileSync(pi, 'utf8') });
  await readSkills(app.url, 'PUT', { scope: 'global', skill_sources: [] });
  expect((await load()).status).toBe('failed');
  app.close();
  const restarted = launch(opts);
  expect(
    (await readSkills(restarted.url)).next.entries.map(({ resolvedPath }) => resolvedPath),
  ).toEqual([added]);
  for (const [file, body] of [
    [old, 'OLD_BODY'],
    [current, 'NEW_BODY'],
    [pi, 'PI_BODY'],
  ] as const)
    expect(readFileSync(file, 'utf8')).toContain(body);
});

test.each(['gpt-live', 'gemini-live'] as const)(
  'skill reload leaves the active %s call pinned and updates both conversations on their next call',
  async (adapter) => {
    const gpt = adapter === 'gpt-live';
    const opts = workspace(`[profile]
prompt="Test voice"
[profile.live]
adapter="${adapter}"
[profile.live.adapters.${adapter}]
model="${gpt ? 'gpt-live-1.1' : 'gemini-live-1'}"
${gpt ? 'responsesModel="fixture"' : ''}`);
    const root = join(opts.cwd, '.agents/skills');
    const original = skill(
      join(opts.root, 'old'),
      'report',
      'CATALOG_BEFORE_SCAN',
      'ORIGINAL_CONTENT',
    );
    const alternative = skill(
      join(opts.root, 'new'),
      'report',
      'CATALOG_AFTER_SCAN',
      'AFTER_CONTENT',
    );
    const installed = join(root, 'report/SKILL.md');
    mkdirSync(dirname(installed), { recursive: true });
    symlinkSync(original, installed);
    trust(opts);
    put(join(opts.cwd, 'CLAUDE.md'), 'RULE_BEFORE_SCAN');
    const voice = provider();
    const gemini = geminiPeer();
    const setups = () =>
      gpt
        ? voice.requests.filter((frame) => frame['type'] === 'session.start')
        : gemini.frames.filter(({ setup }) => setup);
    const app = start(opts, { liveSockets: gpt ? voice.factory : gemini.factory });
    cleanup.push(() => app.close());

    const getSkill = async (id: string) => {
      const args = { name: 'report', resource: null };
      if (gpt) {
        const result = voice.result(id);
        voice.call(id, 'skill_load', args);
        return (await result).item.output;
      }
      const result = gemini.result(id);
      gemini.call({ id, name: 'skill_load', args });
      return JSON.stringify((await result).response.output);
    };
    const first = await client(app.url, cleanup);
    expect(JSON.stringify(setups()[0])).toContain('CATALOG_BEFORE_SCAN');
    expect(JSON.stringify(setups()[0])).not.toContain('ORIGINAL_CONTENT');
    rmSync(installed);
    symlinkSync(alternative, installed);
    put(join(opts.cwd, 'AGENTS.md'), 'RULE_AFTER_SCAN');
    skill(root, 'extra', 'EXTRA_CATALOG_ENTRY');
    const reloaded = await readSkills(app.url, 'POST');
    expect(reloaded.active && selectedSkills(reloaded.active)[0]?.resolvedPath).toBe(original);
    expect(selectedSkills(reloaded.next).map(({ resolvedPath }) => resolvedPath)).toEqual([
      join(root, 'extra/SKILL.md'),
      alternative,
    ]);
    expect(setups()).toHaveLength(1);
    expect(JSON.stringify(voice.requests)).not.toContain('response.create');
    expect(gemini.inputs()).toEqual([]);
    const token = first.welcome?.resumeToken;
    expect(token).toBeDefined();
    first.ws.close();
    await first.closed;
    const active = await client(app.url, cleanup, {
      type: 'hello',
      version: 1,
      resumeToken: token!,
    });
    expect(active.welcome?.resumeToken).not.toBe(token);
    const previous = await getSkill('before');
    // The stored call keeps the description of the call's own catalog, not of the reloaded one.
    const summaries = app.store
      .events(0)
      .flatMap(({ type, data }) =>
        type === 'conversation.transcript'
          ? [(data as { toolEvent?: TranscriptToolEvent }).toolEvent?.skill?.summary]
          : [],
      )
      .filter(Boolean);
    expect(summaries).toEqual(['CATALOG_BEFORE_SCAN', 'CATALOG_BEFORE_SCAN']);
    expect(previous).toContain(original);
    expect(previous).toContain('ORIGINAL_CONTENT');
    expect(previous).not.toContain('AFTER_CONTENT');
    active.ws.send(JSON.stringify({ type: 'finish' }));
    await active.closed;

    for (const next of ['same', 'other']) {
      if (next === 'other') {
        const response = await fetch(new URL('/v1/conversations', app.url), {
          method: 'POST',
          headers: { 'Idempotency-Key': 'second-skill-conversation' },
        });
        expect(response.status).toBe(200);
      }
      const call = await client(app.url, cleanup);
      const instructions = JSON.stringify(setups().at(-1));
      expect(instructions).toContain('CATALOG_AFTER_SCAN');
      expect(instructions).toContain('EXTRA_CATALOG_ENTRY');
      expect(instructions).toContain('RULE_AFTER_SCAN');
      expect(instructions).not.toMatch(/CATALOG_BEFORE_SCAN|RULE_BEFORE_SCAN|AFTER_CONTENT/);
      const result = await getSkill(next);
      expect(result).toContain(alternative);
      expect(result).toContain('AFTER_CONTENT');
      call.ws.send(JSON.stringify({ type: 'finish' }));
      await call.closed;
    }
  },
);

test('skill preferences keep configured paths and distinguish shared and trusted folder choices', async () => {
  const opts = workspace('[profile.sources]\nskill_paths=["extra"]');
  const configured = skill(join(opts.home, 'extra'), 'local', 'Configured path');
  const native = skill(join(opts.root, '.pi/agent/skills'), 'report', 'Pi path');
  const project = skill(join(opts.cwd, '.pi/skills'), 'report', 'Project Pi path');
  const filtered = skill(join(opts.cwd, '.pi/skills'), 'filtered', 'Filtered out');
  put(
    join(opts.cwd, '.ovh/config.toml'),
    'config_version=1\n[profile]\nskills=["local","report"]\n[profile.sources]\nskill_sources=["pi"]',
  );
  const rogue = launch(opts);
  expect(
    (await skillRequest(rogue.url, 'PUT', { scope: 'project', skill_sources: [] })).status,
  ).toBe(400);
  const noOrigin = await fetch(new URL('/v1/settings/skills', rogue.url), { method: 'POST' });
  expect(noOrigin.status).toBe(403);
  expect(
    (await skillRequest(rogue.url, 'PUT', { scope: 'global', skill_paths: ['relative'] })).status,
  ).toBe(400);
  expect(
    selectedSkills((await readSkills(rogue.url)).next).map(({ resolvedPath }) => resolvedPath),
  ).toEqual([configured]);
  rogue.close();

  trust(opts);
  const app = launch(opts);
  const shared = await readSkills(app.url, 'PUT', { scope: 'global', skill_sources: [] });
  expect(shared.global.skill_sources).toEqual({ value: [], origin: 'global-settings' });
  expect(shared.selection.skill_sources).toEqual({ value: ['pi'], origin: 'project' });
  expect(shared.next.entries.find(({ resolvedPath }) => resolvedPath === filtered)?.status).toBe(
    'filtered',
  );
  expect(selectedSkills(shared.next).map(({ resolvedPath }) => resolvedPath)).toEqual([
    project,
    configured,
  ]);
  const folder = await readSkills(app.url, 'PUT', {
    scope: 'project',
    skill_sources: [],
    skill_paths: [],
  });
  expect(folder.selection.skill_sources).toEqual({ value: [], origin: 'project-settings' });
  expect(folder.next.entries).toEqual([]);
  app.close();

  const reopened = launch(opts);
  expect((await readSkills(reopened.url)).next.entries).toEqual([]);
  const reset = await readSkills(reopened.url, 'PUT', {
    scope: 'project',
    skill_sources: null,
    skill_paths: null,
  });
  expect(selectedSkills(reset.next).map(({ resolvedPath }) => resolvedPath)).toEqual([
    project,
    configured,
  ]);
  expect(readFileSync(native, 'utf8')).toContain('Pi path');
  expect(readFileSync(project, 'utf8')).toContain('Project Pi path');
  expect(readFileSync(configured, 'utf8')).toContain('Configured path');
});

function skillSwap(opts: ReturnType<typeof workspace>) {
  const target = join(opts.cwd, '.agents/skills/report/SKILL.md');
  mkdirSync(dirname(target), { recursive: true });
  const pointTo = (version: 'OLD' | 'NEW') => {
    const file = skill(join(opts.root, version), 'report', `DESC_${version}`, `BODY_${version}`);
    symlinkSync(file, target);
  };
  pointTo('OLD');
  trust(opts);
  return async (url: string) => {
    rmSync(target);
    pointTo('NEW');
    const { next } = await readSkills(url, 'POST');
    expect(selectedSkills(next)[0]?.description).toBe('DESC_NEW');
  };
}

test('builtin work keeps the accepted skill selection through the model tool round', async () => {
  const release = Promise.withResolvers<void>();
  const peer = modelPeer(
    'openai-compatible',
    'sequence',
    { name: 'skill_load', input: { name: 'report', resource: null } },
    (round) => (round === 1 ? release.promise : Promise.resolve()),
  );
  cleanup.push(() => {
    release.resolve();
    peer.close();
  });
  const opts = workspace(`[profile.agents.worker]
backend="builtin"
maxConcurrentTasks=1
[profile.agents.worker.model]
adapter="openai-compatible"
model="fixture"
base_url="${peer.url}"`);
  const reload = skillSwap(opts);
  const runtime = launch(opts);
  const ask = (label: string) => runtime.agents.submit('worker', taskText(label), label).taskId;
  const running = ask('First task');
  await peer.ready;
  const pending = ask('Queued task');
  await waitAgentTask(runtime.store, pending, 'queued');
  await reload(runtime.url);
  release.resolve();
  await Promise.all([running, pending].map((id) => waitAgentTask(runtime.store, id, 'completed')));
  await waitAgentTask(runtime.store, ask('New task'), 'completed');
  const inputs = peer.requests.map(({ body }) => JSON.stringify(body['messages']));
  expect(inputs).toHaveLength(4);
  expect(inputs[0]).toContain('DESC_OLD');
  expect(inputs[1]).toContain('BODY_OLD');
  expect(inputs[1]).not.toMatch(/BODY_NEW|DESC_NEW/);
  expect(inputs[2]).toContain('DESC_OLD');
  expect(inputs[3]).toContain('DESC_NEW');
});

test('typed work keeps the accepted skill selection in its separate model', async () => {
  const opts = workspace('[profile.live]\nadapter="fake"');
  const reload = skillSwap(opts);
  const ready = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const turns: ModelTurn[] = [];
  cleanup.push(release.resolve);
  const runtime = start(opts, {
    textModel: {
      async turn(input) {
        turns.push(input);
        if (!input.exchanges.length) {
          if (turns.length === 1) {
            ready.resolve();
            await release.promise;
          }
          return {
            text: '',
            toolCalls: [
              { id: 'read-report', name: 'skill_load', input: { name: 'report', resource: null } },
            ],
            finish: 'tools',
          };
        }
        return { text: 'Finished', toolCalls: [], finish: 'stop' };
      },
    },
  });
  cleanup.push(() => runtime.close());
  const selected = runtime.store.conversations.selected(opts.cwd)!;
  const send = async (label: string) => {
    const response = await fetch(
      new URL(`/v1/conversations/${conversationId(selected)}/messages`, runtime.url),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': label },
        body: JSON.stringify({ text: label }),
      },
    );
    expect(response.status).toBe(200);
    return ((await response.json()) as TypedMessage).id;
  };
  const settle = async (id: TypedMessage['id']) => {
    const terminal = () => !['queued', 'running'].includes(runtime.store.typed.get(id)!.state);
    if (!terminal())
      await new Promise<void>((resolve) => {
        const unsubscribe = runtime.store.subscribe(() => {
          if (!terminal()) return;
          unsubscribe();
          resolve();
        });
      });
    expect(runtime.store.typed.get(id)?.state).toBe('completed');
  };
  const first = await send('First request');
  await ready.promise;
  const queued = await send('Queued request');
  await reload(runtime.url);
  release.resolve();
  await Promise.all([first, queued].map(settle));
  await settle(await send('New request'));
  expect(turns).toHaveLength(6);
  for (const index of [1, 3]) {
    expect(turns[index]?.instructions).toContain('DESC_OLD');
    expect(JSON.stringify(turns[index]?.exchanges)).toContain('BODY_OLD');
    expect(JSON.stringify(turns[index])).not.toMatch(/BODY_NEW|DESC_NEW/);
  }
  expect(turns[5]?.instructions).toContain('DESC_NEW');
  expect(JSON.stringify(turns[5]?.exchanges)).toContain('BODY_NEW');
});

test('imported skill choices take precedence, retain their paths, and coexist with other browser settings', async () => {
  const opts = workspace('default_profile="imported"');
  const profile = join(opts.home, 'profiles/imported/profile.toml');
  const original =
    'config_version=1\n[profile.live]\nadapter="fake"\n[profile.sources]\nskill_sources=["pi"]\nskill_paths=["extra"]';
  put(profile, original);
  const explicit = skill(join(dirname(profile), 'extra'), 'local', 'Imported relative path');
  const pi = skill(join(opts.root, '.pi/agent/skills'), 'pi', 'Native Pi');
  const plan = /ovh migrate apply ([a-z0-9_-]+\.[0-9a-f]{64})/i.exec(previewTransition(opts));
  expect(plan?.[1]).toBeDefined();
  applyTransition(opts, plan![1]!);

  const app = launch(opts);
  const shared = await readSkills(app.url, 'PUT', {
    scope: 'global',
    skill_sources: [],
    skill_paths: [],
  });
  expect(shared.projectTrusted).toBe(false);
  expect(shared.project).toBeNull();
  expect(shared.global.skill_sources).toEqual({ value: [], origin: 'global-settings' });
  expect(shared.selection.skill_sources).toEqual({ value: ['pi'], origin: 'imported-profile' });
  expect(shared.selection.skill_paths).toEqual({
    value: [dirname(dirname(explicit))],
    origin: 'imported-profile',
  });
  expect(selectedSkills(shared.next).map(({ resolvedPath }) => resolvedPath)).toEqual([
    pi,
    explicit,
  ]);

  const editor = await readSkills(app.url, 'PUT', { scope: 'folder', skill_sources: [] });
  expect(editor.selection.skill_sources).toEqual({ value: [], origin: 'folder-settings' });
  expect(selectedSkills(editor.next).map(({ resolvedPath }) => resolvedPath)).toEqual([explicit]);
  const earcons = new URL('/v1/settings/earcons', app.url);
  const sound = await fetch(earcons, {
    method: 'PUT',
    body: JSON.stringify({ enabled: false }),
    headers: { Origin: earcons.origin, 'Content-Type': 'application/json' },
  });
  expect(sound.status).toBe(200);
  app.close();

  const reopened = launch(opts);
  expect((await readSkills(reopened.url)).selection.skill_sources).toEqual({
    value: [],
    origin: 'folder-settings',
  });
  const reset = await readSkills(reopened.url, 'PUT', { scope: 'folder', skill_sources: null });
  expect(reset.selection.skill_sources).toEqual({ value: ['pi'], origin: 'imported-profile' });
  const savedSound = await fetch(new URL('/v1/settings/earcons', reopened.url));
  expect(await savedSound.json()).toMatchObject({ values: { enabled: false } });
  expect(readFileSync(profile, 'utf8')).toBe(original);
});

test('same-name skills from explicit directories outside the home have distinct installed paths', async () => {
  const base = workspace();
  const opts = { ...base, home: join(base.root, 'installation', 'ovh') };
  put(join(opts.home, 'config.toml'), 'config_version=1');
  const one = join(opts.root, 'one');
  const two = join(opts.root, 'two');
  const first = skill(one, 'review');
  const second = skill(two, 'review');
  const app = launch(opts);
  const { next } = await readSkills(app.url, 'PUT', {
    scope: 'global',
    skill_paths: [one, two],
  });
  expect(next.entries.map(({ installedPath, status }) => ({ installedPath, status }))).toEqual([
    { installedPath: first, status: 'shadowed' },
    { installedPath: second, status: 'selected' },
  ]);
  const response = await fetch(new URL('/v1/settings/instructions', app.url));
  expect(((await response.json()) as InstructionSettings).skills).toEqual([
    { path: '…/review/SKILL.md', kind: 'skill', loaded: true },
  ]);
});
