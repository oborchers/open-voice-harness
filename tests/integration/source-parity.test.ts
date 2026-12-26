import { afterEach, expect, spyOn, test } from 'bun:test';
import { mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { configuration, doctor, trust } from '@ovh/server';
import { startTestRuntime as start } from '../fixtures/runtime';
import { taskText } from '@ovh/core';
import { sourcePrompt } from '@ovh/tools';
import type { LiveSocketFactory } from '@ovh/core/contracts';
import { loadSources } from '../../packages/server/src/bootstrap/sources';
import { workspace, put, cleanup, outcome } from './mcp-helpers';
import { modelPeer } from './model-peer';
import { answerOffers } from '../fixtures/voice-offer';
import { geminiPeer } from './live-tool-helper';

const close: (() => unknown)[] = [];
const previousNativeSkillSources = 'skill_sources=["codex","opencode","claude"]';
afterEach(() => {
  close
    .splice(0)
    .reverse()
    .forEach((fn) => fn());
  cleanup
    .splice(0)
    .reverse()
    .forEach((fn) => fn());
});
function skill(
  root: string,
  name: string,
  description = 'Read the project and apply its documented conventions.',
) {
  const path = join(root, name, 'SKILL.md');
  put(
    path,
    `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\nLAZY_SKILL_BODY`,
  );
  return path;
}
function sourcesFixture(opts: ReturnType<typeof workspace>) {
  put(join(opts.home, 'AGENTS.md'), 'GLOBAL_SHARED_RULE');
  put(join(opts.cwd, 'AGENTS.md'), 'PROJECT_SHARED_RULE');
  put(join(opts.cwd, 'CLAUDE.md'), 'CLAUDE_PROJECT_RULE');
  put(join(opts.cwd, '.claude/CLAUDE.md'), 'NESTED_CLAUDE_RULE');
  const roots = [
    join(opts.root, '.agents/skills'),
    join(opts.root, '.claude/skills'),
    join(opts.root, '.codex/skills'),
    join(opts.root, '.config/opencode/skills'),
    join(opts.home, 'skills'),
    join(opts.cwd, '.agents/skills'),
    join(opts.cwd, '.claude/skills'),
    join(opts.cwd, '.codex/skills'),
    join(opts.cwd, '.opencode/skills'),
    join(opts.cwd, '.ovh/skills'),
  ];
  for (let index = 0; index < 100; index++) {
    const name = `skill-${index.toString().padStart(3, '0')}`;
    skill(
      roots[index % roots.length]!,
      name,
      `Review ${name} tasks using the repository instructions. Read supporting references when needed, inspect the relevant code, and report the changes with evidence from focused verification.`,
    );
  }
  put(
    join(opts.cwd, '.claude/agents/reviewer.md'),
    '---\nname: reviewer\ndescription: Review a change\n---\nLAZY_AGENT_BODY',
  );
  put(
    join(opts.cwd, '.codex/agents/nested/reviewer.toml'),
    'name="reviewer"\ndescription="Review with Codex"\ndeveloper_instructions="LAZY_CODEX_BODY"',
  );
  put(
    join(opts.root, '.config/opencode/agents/reviewer.md'),
    '---\ndescription: Review with OpenCode\n---\nLAZY_OPEN_BODY',
  );
  return roots;
}
function voicePeer() {
  const requests: {
    type?: string;
    session?: {
      instructions: string;
      delegation: { responses: { instructions: string; tools: { name: string }[] } };
    };
    setup?: { system_instruction: string; tools: { name: string }[] };
  }[] = [];
  const google = geminiPeer();
  const factory: LiveSocketFactory & { http: typeof google.factory.http } = {
    http: (request) => {
      if (!request.url.endsWith(':webrtc'))
        requests.push({ setup: request.body as (typeof requests)[number]['setup'] & object });
      return google.factory.http(request);
    },
    open(events) {
      queueMicrotask(() => events.open());
      return {
        send(raw) {
          const value = JSON.parse(raw) as (typeof requests)[number];
          requests.push(value);
          if (value.type === 'session.start')
            events.message(JSON.stringify({ type: 'session.started' }));
          return true;
        },
        close() {},
      };
    },
  };
  return { factory, requests };
}
async function voiceConnect(url: string) {
  const ws = new WebSocket(`${url.replace('http:', 'ws:')}v1/audio`, 'ovh.audio.v1');
  close.push(() => ws.close());
  answerOffers(ws);
  const ready = new Promise<void>((done, reject) => {
    ws.onmessage = ({ data }) => {
      if (typeof data === 'string' && (JSON.parse(data) as { type: string }).type === 'ready')
        done();
    };
    ws.onerror = () => reject(new Error('Voice connection failed'));
  });
  await new Promise<void>((done) => {
    ws.onopen = () => done();
  });
  ws.send(JSON.stringify({ type: 'hello', version: 1, capabilities: ['rtc'], newStart: true }));
  await ready;
}

test.each(['gpt-live', 'gemini-live'])(
  '%s receives skill and agent catalogs separately from its callable tools',
  async (adapter) => {
    const peer = modelPeer('openai-compatible', 'sequence', {
      name: 'skill_load',
      input: { name: 'skill-099', resource: null },
    });
    close.push(() => peer.close());
    const opts = workspace(`[profile]
prompt="Voice routing"
backend_prompt="Voice delegation"
[profile.live]
adapter="${adapter}"
[profile.live.adapters.${adapter}]
model="${adapter === 'gpt-live' ? 'gpt-live-1.1' : 'gemini-live-1'}"
${adapter === 'gpt-live' ? 'responsesModel="fixture"' : ''}
[profile.idle]
policy="active"
[profile.sources]
${previousNativeSkillSources}
[profile.agents.worker]
backend="builtin"
prompt="TASK_SPECIFIC_INSTRUCTIONS"
[profile.agents.worker.model]
adapter="openai-compatible"
model="fixture"
base_url="${peer.url}"
`);
    sourcesFixture(opts);
    const cwd = join(opts.cwd, 'nested');
    put(join(cwd, 'CLAUDE.md'), 'CHILD_CLAUDE_RULE');
    put(join(cwd, '.claude/CLAUDE.md'), 'CHILD_NESTED_CLAUDE_RULE');
    trust(opts);
    trust({ ...opts, cwd });
    const voice = voicePeer();
    const app = start({ ...opts, cwd }, { liveSockets: voice.factory });
    close.push(() => app.close());
    await voiceConnect(app.url);
    const terminal = new Promise<void>((done) => {
      app.attention.subscribe(() => done());
    });
    const accepted = app.agents.submit('worker', taskText('Use the selected skill'), 'once');
    await terminal;
    expect(app.agents.result(accepted.taskId).state).toBe('completed');
    const shared = sourcePrompt(app.sources);
    const startup = voice.requests.find((entry) => entry.session || entry.setup)!;
    const { session, setup } = startup;
    const prompts = session
      ? [session.instructions, session.delegation.responses.instructions]
      : [setup!.system_instruction];
    const modelInput = peer.requests[0]!.body;
    const messages = modelInput['messages'] as { role: string; content: string }[];
    const builtin = messages.find((entry) => entry.role === 'system')!.content;
    for (const prompt of [...prompts, builtin]) {
      expect(
        prompt.match(/\b(?:GLOBAL_SHARED_RULE|PROJECT_SHARED_RULE|CHILD_CLAUDE_RULE)\b/g),
      ).toEqual(['GLOBAL_SHARED_RULE', 'PROJECT_SHARED_RULE', 'CHILD_CLAUDE_RULE']);
      for (const suppressed of [
        'CLAUDE_PROJECT_RULE',
        'NESTED_CLAUDE_RULE',
        'CHILD_NESTED_CLAUDE_RULE',
      ])
        expect(prompt).not.toContain(suppressed);
    }
    for (const prompt of prompts) {
      expect(prompt).toContain('"skill_catalog":');
      expect(prompt).toContain('"agent_catalog":');
      expect(prompt).toContain('"name":"skill-099"');
      expect(prompt).toContain('Review a change');
      expect(prompt).toContain('Skills are instructions, not callable tools.');
      expect(prompt).toContain('A matching skill is a capability you can use.');
      expect(prompt).toContain('Call skill_load with the skill name and no resource');
      expect(prompt).not.toContain('LAZY_SKILL_BODY');
      expect(prompt).toContain('Configured agents: ["worker"]');
      expect(prompt).toContain('list configured agents separately');
    }
    const declarations = session ? session.delegation.responses.tools : setup!.tools;
    const toolNames = declarations.map(({ name }) => name);
    expect(toolNames).toContain('agent_list');
    expect(toolNames).toContain('read');
    expect(toolNames).toContain('skills_list');
    expect(toolNames).toContain('skill_load');
    expect(toolNames).not.toContain('skill-099');
    expect(toolNames).not.toContain('reviewer');
    // Only a delegate holds the declarations away from the speaking model, which then needs names.
    for (const prompt of prompts)
      expect(prompt.includes(JSON.stringify(toolNames))).toBe(Boolean(session));
    expect(builtin).toContain(shared);
    expect(builtin).not.toContain('LAZY_SKILL_BODY');
    expect(builtin).not.toContain('LAZY_AGENT_BODY');
    expect(builtin).toContain('TASK_SPECIFIC_INSTRUCTIONS');
    expect(app.sources.skills).toHaveLength(100);
    const skillPath = app.sources.skills.find(({ name }) => name === 'skill-099')!.path;
    // A skill opens by its name, so no path takes up room.
    for (const prompt of prompts) expect(prompt).not.toContain(JSON.stringify(skillPath));
    const body = await app.tools.invoke('read', { path: skillPath, offset: 0, limit: 1000 });
    expect(outcome(body).status).toBe('succeeded');
    expect(body.text).toContain('LAZY_SKILL_BODY');
    expect(app.sources.agentDefinitions).toHaveLength(3);
    const list = outcome(await app.tools.invoke('skills_list', { offset: 0 })).result as {
      names: string[];
    };
    expect(list).toMatchObject({ total: 100, nextOffset: null });
    expect(list.names).toHaveLength(100);
    expect(JSON.stringify(peer.requests[1]!.body)).toContain('LAZY_SKILL_BODY');
    expect(JSON.stringify(peer.requests[1]!.body)).toContain('tool:skill_load');
    expect(JSON.stringify(peer.requests[1]!.body)).toContain('external');
    for (const definition of app.sources.agentDefinitions!) {
      const read = await app.tools.invoke('read', {
        path: definition.path,
        offset: 0,
        limit: 1000,
      });
      expect(outcome(read).status).toBe('succeeded');
      expect(read.text).toContain('LAZY_');
      expect(read.source).toBe(`file:${definition.path}`);
    }
    console.log(
      JSON.stringify({
        sourceParityMeasurement: {
          skills: app.sources.skills.length,
          sharedUtf8Bytes: Buffer.byteLength(shared),
          adapter,
          voiceUtf8Bytes: Buffer.byteLength(prompts[0]!),
          builtinUtf8Bytes: Buffer.byteLength(builtin),
        },
      }),
    );
  },
);

/** Enough skills that even their short overview passes the budget of the voice model. */
const manySkills = 600;
function largeCatalog(backendPrompt?: string, contextLimit?: number) {
  const opts = workspace(`[profile]
${backendPrompt ? `backend_prompt=${JSON.stringify(backendPrompt)}` : ''}
[profile.live]
adapter="gpt-live"
[profile.live.adapters.gpt-live]
model="gpt-live-1.1"
responsesModel="fixture"
${contextLimit === undefined ? '' : `contextLimit=${contextLimit}`}
[profile.tools]
enabled=["agent_list", "agent_submit", "read_live_instructions"]
`);
  const description = 'Review the sample repository and summarize the findings. '.repeat(16);
  for (let index = 0; index < manySkills; index++)
    skill(join(opts.home, 'skills'), `fixture-${index}`, description);
  put(
    join(opts.root, '.claude/agents/reviewer.md'),
    '---\nname: complete-catalog-reviewer\ndescription: Review a change\n---\nLAZY_AGENT_BODY',
  );
  return opts;
}

test.each(['', 'Delegation fixture'])(
  'GPT-Live keeps the full catalog in the Responses startup payload (backend prompt: %j)',
  async (backendPrompt) => {
    const opts = largeCatalog(backendPrompt);
    const voice = voicePeer();
    const app = start(opts, { liveSockets: voice.factory });
    close.push(() => app.close());
    await voiceConnect(app.url);
    const { instructions, delegation } = voice.requests.find(({ session }) => session)!.session!;
    expect(instructions).toContain('Delegate questions about available capabilities');
    expect(instructions).not.toContain('follow nextOffset until null');
    expect(instructions).not.toContain(`fixture-${manySkills - 1}`);
    const backend = delegation.responses.instructions;
    expect(backend).not.toContain('[Instruction source');
    expect(backend).not.toContain('follow nextOffset until null');
    expect(backend).toContain('Do not call read_live_instructions for instruction source 1');
    expect(backend).toContain('This call has no usable read tool.');
    expect(backend).toContain('You can use skills only through a configured agent');
    expect(backend).not.toContain('LAZY_AGENT_BODY');
    if (backendPrompt) expect(backend).toStartWith(backendPrompt);
    const names = delegation.responses.tools.map(({ name }) => name);
    expect(names).toContain('read_live_instructions');
    expect(names).not.toContain('read');
    let catalog = '';
    let offset: number | null = 0;
    while (offset !== null) {
      const page = await app.tools.invoke('read_live_instructions', { source: 1, offset });
      const result = outcome(page).result as { text: string; nextOffset: number | null };
      catalog += result.text;
      offset = result.nextOffset;
    }
    expect(backend.includes(catalog)).toBe(true);
    expect(catalog).toContain('complete-catalog-reviewer');
    const parsed = JSON.parse(catalog) as { skill_catalog: { skills: { name: string }[] } };
    expect(parsed.skill_catalog.skills).toHaveLength(manySkills);
    expect(parsed.skill_catalog.skills.map(({ name }) => name)).toContain(
      `fixture-${manySkills - 1}`,
    );
  },
);

test('GPT-Live delegates catalog questions and pages only deferred rule files', async () => {
  const opts = largeCatalog();
  put(
    join(opts.home, 'AGENTS.md'),
    'Use the established workflow for this workspace.\n'.repeat(2200),
  );
  const voice = voicePeer();
  const app = start(opts, { liveSockets: voice.factory });
  close.push(() => app.close());
  await voiceConnect(app.url);
  const { instructions, delegation } = voice.requests.find(({ session }) => session)!.session!;
  expect(instructions).toContain('Delegate questions about available capabilities');
  expect(instructions).toContain('Do not page through the skill and agent catalog');
  expect(instructions).not.toContain('skill and agent catalog]');
  expect(instructions).toContain('[Instruction source 1:');
  expect(instructions).toContain('read the referenced rule files using read_live_instructions');
  expect(instructions).toContain('follow nextOffset until null');
  expect(delegation.responses.instructions).toContain(
    'Do not call read_live_instructions for instruction source 2',
  );
  expect(delegation.responses.instructions).toContain('[Instruction source 1:');
  expect(delegation.responses.instructions).toContain('complete-catalog-reviewer');
});

test('GPT-Live pages the complete catalog when it cannot fit in Responses startup', async () => {
  const opts = largeCatalog('Delegation fixture', 20000);
  const voice = voicePeer();
  const app = start(opts, { liveSockets: voice.factory });
  close.push(() => app.close());
  await voiceConnect(app.url);
  const { instructions, delegation } = voice.requests.find(({ session }) => session)!.session!;
  for (const prompt of [instructions, delegation.responses.instructions]) {
    expect(prompt).toContain('[Instruction source 1: skill and agent catalog]');
    expect(prompt).not.toContain(`fixture-${manySkills - 1}`);
  }
  const pages: string[] = [];
  let offset: number | null = 0;
  while (offset !== null) {
    const page = await app.tools.invoke('read_live_instructions', { source: 1, offset });
    const result = outcome(page).result as { text: string; nextOffset: number | null };
    pages.push(result.text);
    offset = result.nextOffset;
  }
  const parsed = JSON.parse(pages.join('')) as { skill_catalog: { skills: { name: string }[] } };
  expect(parsed.skill_catalog.skills.map(({ name }) => name).sort()).toEqual(
    app.sources.skills.map(({ name }) => name).sort(),
  );
});

test('trust excludes native project sources and permits ancestor discovery only inside a trusted boundary', () => {
  const opts = workspace(`[profile.sources]\n${previousNativeSkillSources}`);
  sourcesFixture(opts);
  let loaded = loadSources(configuration(opts), []);
  expect(loaded.sources.skills).toHaveLength(50);
  expect(loaded.sources.instructions.map((entry) => entry.text)).toEqual(['GLOBAL_SHARED_RULE']);
  expect(loaded.sources.agentDefinitions).toHaveLength(1);
  put(join(opts.root, 'AGENTS.md'), 'OUTSIDE_TRUST');
  const child = join(opts.cwd, 'nested');
  mkdirSync(child);
  put(join(child, 'AGENTS.override.md'), 'CHILD_OVERRIDE');
  put(join(child, 'AGENTS.md'), 'CHILD_SUPERSEDED');
  trust(opts);
  trust({ ...opts, cwd: child });
  loaded = loadSources(configuration({ ...opts, cwd: child }), []);
  expect(loaded.sources.instructions.map((entry) => entry.text)).toEqual([
    'GLOBAL_SHARED_RULE',
    'PROJECT_SHARED_RULE',
    'CHILD_OVERRIDE',
  ]);
  expect(loaded.prompt).not.toContain('OUTSIDE_TRUST');
  expect(loaded.prompt).not.toContain('CHILD_SUPERSEDED');
  expect(loaded.sources.skills).toHaveLength(100);
});

test('recursive discovery deduplicates installed aliases, preserves project precedence and reads large YAML headers', () => {
  const opts = workspace('[profile.sources]\nskill_sources=["claude"]');
  const global = skill(join(opts.root, '.agents/skills/nested'), 'shared', 'Global description');
  mkdirSync(join(opts.root, '.claude/skills'), { recursive: true });
  symlinkSync(join(opts.root, '.agents/skills'), join(opts.root, '.claude/skills/alias'));
  let loaded = loadSources(configuration(opts), []);
  expect(loaded.sources.skills).toHaveLength(1);
  expect(loaded.sources.skills[0]?.path).toBe(global);
  skill(join(opts.cwd, '.agents/skills'), 'shared', 'Project description');
  const path = join(opts.cwd, '.agents/skills/long-header/SKILL.md');
  put(
    path,
    `---\nmetadata: ${'x'.repeat(10000)}\nname: long-header\ndescription: |\n  This is a literal\n  multiline description.\n---\n${'BODY'.repeat(30000)}`,
  );
  symlinkSync(join(opts.root, '.agents/skills'), join(opts.root, '.agents/skills/cycle'));
  trust(opts);
  loaded = loadSources(configuration(opts), []);
  expect(loaded.sources.skills).toHaveLength(2);
  expect(loaded.sources.skills.find((entry) => entry.name === 'shared')?.description).toBe(
    'Project description',
  );
  expect(loaded.prompt).toContain('multiline description.');
  expect(loaded.prompt).not.toContain('BODY');
  expect(loaded.sources.diagnostics).toEqual([]);
  expect(readFileSync(path, 'utf8').length).toBeGreaterThan(100000);
});

test('standard metadata boundaries and malformed agent definitions are diagnosed', () => {
  const opts = workspace();
  const root = join(opts.home, 'skills');
  skill(root, 'a'.repeat(64), 'ä'.repeat(1024));
  skill(root, 'a'.repeat(65));
  skill(root, 'too-long', 'ä'.repeat(1025));
  put(join(root, 'broken/SKILL.md'), '---\nname: broken');
  put(join(root, 'array/SKILL.md'), '---\n[]\n---');
  put(join(opts.root, '.claude/agents/bad.md'), '---\nname: bad\n---');
  put(join(opts.root, '.codex/agents/bad.toml'), 'invalid toml');
  const { sources } = loadSources(configuration(opts), []);
  expect(sources.skills.map((entry) => entry.name)).toEqual(['a'.repeat(64)]);
  expect(sources.agentDefinitions).toEqual([]);
  expect(sources.diagnostics).toHaveLength(6);
});

test('native path overrides apply only with opt-in in the standard OVH home', async () => {
  const { sourceLocations } = await import('../../packages/server/src/platform/source-locations');
  const { globalFolder } = await import('../../packages/server/src/platform/runtime');
  const opts = workspace('[profile.sources]\nskill_sources=["pi","codex","opencode","claude"]');
  const loaded = configuration(opts);
  const standard = { ...loaded, home: globalFolder() };
  const previous = [
    'CODEX_HOME',
    'CLAUDE_CONFIG_DIR',
    'XDG_CONFIG_HOME',
    'PI_CODING_AGENT_DIR',
  ].map((name) => [name, process.env[name]] as const);
  try {
    for (const [name] of previous) delete process.env[name];
    const defaults = sourceLocations(standard)[0]!;
    expect(defaults.skills.some(({ path }) => path.endsWith('/.agents/skills'))).toBe(true);
    expect(defaults.skills.some(({ path }) => path.endsWith('/.pi/agent/skills'))).toBe(true);
    process.env['CODEX_HOME'] = join(opts.root, 'codex-config');
    process.env['CLAUDE_CONFIG_DIR'] = join(opts.root, 'claude-config');
    process.env['XDG_CONFIG_HOME'] = join(opts.root, 'xdg-config');
    process.env['PI_CODING_AGENT_DIR'] = join(opts.root, 'pi-config');
    const global = sourceLocations(standard)[0]!;
    expect(global.skills.map(({ path }) => path)).toContain(join(opts.root, 'codex-config/skills'));
    expect(global.skills.map(({ path }) => path)).toContain(
      join(opts.root, 'claude-config/skills'),
    );
    expect(global.skills.map(({ path }) => path)).toContain(
      join(opts.root, 'xdg-config/opencode/skills'),
    );
    expect(global.skills.map(({ path }) => path)).toContain(join(opts.root, 'pi-config/skills'));
    expect(global.skills.some(({ path }) => path.endsWith('/.pi/agent/skills'))).toBe(false);
    expect(global.ruleRoot).toBe(globalFolder());

    skill(join(opts.root, 'codex-config/skills'), 'ambient-codex');
    skill(join(opts.root, 'claude-config/skills'), 'ambient-claude');
    skill(join(opts.root, 'xdg-config/opencode/skills'), 'ambient-opencode');
    skill(join(opts.root, 'pi-config/skills'), 'ambient-pi');
    skill(join(opts.root, '.pi/agent/skills'), 'isolated-pi');
    expect(loadSources(loaded, []).sources.skills.map(({ name }) => name)).toEqual(['isolated-pi']);

    process.env['PI_CODING_AGENT_DIR'] = '~/moved-pi';
    const user = join(globalFolder(), '..');
    expect(sourceLocations(standard)[0]!.skills.map(({ path }) => path)).toContain(
      join(user, 'moved-pi/skills'),
    );
    process.env['PI_CODING_AGENT_DIR'] = '~';
    expect(sourceLocations(standard)[0]!.skills.map(({ path }) => path)).toContain(
      join(user, 'skills'),
    );
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('installed skill link names validate metadata while bodies and resources stay at the canonical target', async () => {
  const opts = workspace();
  const target = join(opts.root, 'store/abc123');
  put(
    join(target, 'SKILL.md'),
    '---\nname: foo\ndescription: Linked store installation\n---\nLINKED_BODY',
  );
  put(join(target, 'references/guide.md'), 'LINKED_RESOURCE');
  mkdirSync(join(opts.root, '.agents/skills'), { recursive: true });
  symlinkSync(target, join(opts.root, '.agents/skills/foo'));
  const app = start(opts);
  close.push(() => app.close());
  expect(app.sources.skills).toHaveLength(1);
  expect(app.sources.skills[0]?.path).toBe(join(target, 'SKILL.md'));
  expect((await app.tools.invoke('skill_load', { name: 'foo', resource: null })).text).toContain(
    'LINKED_BODY',
  );
  expect(
    outcome(await app.tools.invoke('skill_load', { name: 'foo', resource: 'references/guide.md' }))
      .result,
  ).toMatchObject({ text: 'LINKED_RESOURCE' });
  expect(
    outcome(await app.tools.invoke('skill_load', { name: 'foo', resource: '../outside' })).status,
  ).toBe('failed');
});

test('a trusted home never contributes foreign global rules through the project ancestor chain', () => {
  const opts = workspace();
  put(join(opts.home, 'AGENTS.md'), 'OVH_GLOBAL');
  put(join(opts.root, 'AGENTS.md'), 'HOME_AGENT_RULE');
  put(join(opts.root, 'CLAUDE.md'), 'HOME_CLAUDE_RULE');
  put(join(opts.root, '.claude/CLAUDE.md'), 'HOME_DOT_CLAUDE_RULE');
  put(join(opts.cwd, 'AGENTS.md'), 'PROJECT_RULE');
  trust({ ...opts, cwd: opts.root });
  trust(opts);
  const loaded = loadSources(configuration(opts), []);
  expect(loaded.sources.instructions.map((entry) => entry.text)).toEqual([
    'OVH_GLOBAL',
    'PROJECT_RULE',
  ]);
  const atHome = loadSources(configuration({ ...opts, cwd: opts.root }), []);
  expect(atHome.sources.instructions.map((entry) => entry.text)).toEqual(['OVH_GLOBAL']);
});

test('Codex definition discovery rejects oversized or non-regular TOML and keeps valid definitions readable', async () => {
  const opts = workspace();
  const root = join(opts.root, '.codex/agents');
  put(
    join(root, 'oversized.toml'),
    `name="oversized"\ndescription="Large definition"\ndeveloper_instructions="${'x'.repeat(65536)}"`,
  );
  mkdirSync(join(root, 'directory.toml'));
  put(
    join(root, 'valid.toml'),
    'name="valid"\ndescription="Regular bounded definition"\ndeveloper_instructions="BODY"',
  );
  const app = start(opts);
  close.push(() => app.close());
  expect(app.sources.agentDefinitions?.map((entry) => entry.name)).toEqual(['valid']);
  expect(app.sources.diagnostics?.join()).toContain('Agent definition exceeds 65536 bytes');
  expect(app.sources.diagnostics?.join()).toContain('Source must be a regular file');
  const read = await app.tools.invoke('read', {
    path: join(root, 'valid.toml'),
    offset: 0,
    limit: 100,
  });
  expect(outcome(read).status).toBe('succeeded');
  expect(read.text).toContain('BODY');
});

test('startup and doctor report invalid agent metadata without its contents', async () => {
  const opts = workspace();
  const root = join(opts.root, '.claude/agents');
  const malformed = join(root, 'malformed.md');
  put(malformed, '---\nname: malformed\ndescription: Review: SYNTHETIC_YAML_VALUE\n---\nBODY');
  const badToml = join(opts.root, '.codex/agents/malformed.toml');
  put(badToml, 'description = [SYNTHETIC_TOML_VALUE');
  put(join(root, 'valid.md'), '---\nname: valid\ndescription: Review changes\n---\nBODY');
  const app = start(opts);
  close.push(() => app.close());
  expect(app.sources.agentDefinitions?.map(({ name }) => name)).toEqual(['valid']);
  const events = app.store.events(0).filter(({ type }) => type === 'sources.diagnostic');
  expect(JSON.stringify(events)).toContain(
    `${malformed}: Error: Invalid YAML frontmatter at line 3, column 14`,
  );
  const fetchMock = spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(null, { status: 401 }),
  );
  close.push(() => fetchMock.mockRestore());
  const warnings = (await doctor(opts)).filter(({ status }) => status === 'WARN');
  const output = warnings.map(({ message }) => message).join('\n');
  expect(output).toContain(`${malformed}: Error: Invalid YAML frontmatter at line 3, column 14`);
  expect(output).toContain(`${badToml}: Error: Invalid TOML at line 1, column `);
  expect(output).not.toContain('SYNTHETIC_');
});
