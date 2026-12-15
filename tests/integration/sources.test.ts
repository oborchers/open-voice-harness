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
import { trust, configuration } from '@ovh/server';
import { conversationId, taskText } from '@ovh/core';
import type { InstructionSettings, ModelTurn, TypedMessage } from '@ovh/core/contracts';
import { startTestRuntime as start } from '../fixtures/runtime';
import { skillCatalog, sourcePrompt } from '@ovh/tools';
import type { JsonValue } from '@ovh/core/contracts';
import { loadSources } from '../../packages/server/src/bootstrap/sources';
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
model="${gpt ? 'gpt-live-1.1' : 'gemini-4-live'}"
transport="websocket"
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
  const { sources, ruleFiles } = loadSources(configuration(opts), []);
  expect(sources.instructions).toEqual([
    { path: join(opts.home, first), text: `global ${first}`, source: 'global', trusted: true },
    { path: join(opts.cwd, first), text: `project ${first}`, source: 'project', trusted: true },
  ]);
  expect(ruleFiles).toEqual([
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
  const { sources, ruleFiles } = loadSources(configuration(opts), []);
  expect(sources.instructions).toEqual([]);
  expect(sources.diagnostics).toEqual([]);
  expect(ruleFiles).toEqual([]);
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
  const { sources, ruleFiles } = loadSources(configuration(opts), []);
  expect(sources.instructions).toEqual([
    { path: project, text: 'Shared rule', source: 'project', trusted: true },
  ]);
  expect(sources.diagnostics).toEqual([expect.stringContaining(`${global}: `)]);
  expect(ruleFiles).toEqual([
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
  const response = await fetch(new URL('/v1/settings/rule-files', runtime.url));
  expect(await response.json()).toEqual([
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
  const list = await runtime.tools.invoke('skills_list', { offset: 0 });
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
  expect(catalog.nextOffset).toBeNull();
  expect(catalog.truncated).toBe(false);
  expect(catalog.skipped).toEqual([]);
  expect(skillCatalog(catalogSources, 5).skills).toHaveLength(5);
  expect(skillCatalog(catalogSources, 100).skills).toEqual([]);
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

test('browser rule files report the runtime snapshot and omit source contents', async () => {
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
    const response = await fetch(new URL('/v1/settings/rule-files', runtime.url));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual([
      { path: '~/home/AGENTS.md', kind: 'global-rule', loaded: true },
      { path: './AGENTS.override.md', kind: 'project-rule', loaded: false },
      { path: './.ovh/skills/example/SKILL.md', kind: 'skill', loaded: true },
      { path: '…/detached/SKILL.md', kind: 'skill', loaded: true },
    ]);
  } finally {
    runtime.close();
    rmSync(root, { force: true, recursive: true });
  }
});
