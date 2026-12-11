import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { start, trust, configuration } from '@ovh/server';
import { skillCatalog, sourcePrompt } from '@ovh/tools';
import type { JsonValue } from '@ovh/core/contracts';
import { loadSources } from '../../packages/server/src/bootstrap/sources';
import {
  sourceFile,
  skillResource,
  boundedText,
} from '../../packages/server/src/platform/source-files';
import { boundRules } from '../../packages/server/src/platform/source-loader';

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

test('rules concatenate global, working folder, then explicit profile files without ancestor discovery', () => {
  const opts = workspace('[profile.sources]\ninstruction_paths=["CLAUDE.md"]');
  put(join(opts.home, 'AGENTS.md'), 'GLOBAL');
  put(join(opts.cwd, 'AGENTS.md'), 'PROJECT');
  put(join(opts.root, 'AGENTS.md'), 'FORBIDDEN_ANCESTOR');
  put(join(opts.cwd, 'CLAUDE.md'), 'NOT_AUTODISCOVERED');
  put(join(opts.home, 'CLAUDE.md'), 'PROFILE');
  trust(opts);
  const { sources, prompt } = loadSources(configuration(opts), []);
  expect(sources.instructions.map((rule) => rule.text)).toEqual(['GLOBAL', 'PROJECT', 'PROFILE']);
  expect(prompt).not.toContain('FORBIDDEN_ANCESTOR');
  expect(prompt).not.toContain('NOT_AUTODISCOVERED');
  expect(sources.origins[`instructions.${opts.cwd}/AGENTS.md`]).toBe('project');
  expect(sources.origins[`instructions.${opts.home}/CLAUDE.md`]).toBe('profile');
});
test('an explicitly repeated rule path moves to the last layer position', () => {
  const opts = workspace('[profile.sources]\ninstruction_paths=["AGENTS.md"]');
  put(join(opts.home, 'AGENTS.md'), 'GLOBAL_RESELECTED');
  put(join(opts.cwd, 'AGENTS.md'), 'PROJECT');
  trust(opts);
  const { sources } = loadSources(configuration(opts), []);
  expect(sources.instructions.map((rule) => rule.text)).toEqual(['PROJECT', 'GLOBAL_RESELECTED']);
  expect(sources.instructions[1]?.source).toBe('profile');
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
test('same skill name uses last trusted layer, allowlist selects, and only metadata reaches prompt or list', async () => {
  const opts = workspace('[profile]\nskills=["example"]\n[profile.sources]\nskill_paths=["extra"]');
  skill(join(opts.home, 'skills'), 'example', 'Global description');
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
test('malformed SKILL.md is diagnosed, YAML block metadata works, and discovery cannot escape via symlinks', () => {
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
  expect(sources.skills.map((entry) => entry.name)).toEqual(['good']);
  expect(sources.skills[0]?.description).toBe('This is a folded description.');
  expect(sources.diagnostics).toHaveLength(invalid.length + 2);
});
test('byte limits preserve UTF-8, mark file and total truncation, and bound a catalog with continuation', () => {
  const opts = workspace('[profile.sources]\nrule_file_bytes=256\nrule_total_bytes=256');
  put(join(opts.home, 'AGENTS.md'), 'ä'.repeat(200));
  put(join(opts.cwd, 'AGENTS.md'), 'NEXT');
  trust(opts);
  const { sources, prompt } = loadSources(configuration(opts), []);
  expect(
    Buffer.byteLength(sources.instructions.map((rule) => rule.text).join('')),
  ).toBeLessThanOrEqual(256);
  expect(sources.instructions[0]?.text).toContain('[truncated:');
  expect(prompt).not.toContain('�');
  expect(prompt).toContain('"rule_sources_truncated":true');
  expect(sources.diagnostics?.join()).toContain('total rule byte limit');
  expect(sourceFile(join(opts.home, 'AGENTS.md'), 257).truncated).toBe(true);
  expect(boundedText('unchanged', 256)).toEqual({ text: 'unchanged', truncated: false });
  const catalogSources = {
    ...sources,
    skills: Array.from({ length: 10 }, (_, index) => ({
      name: `skill-${index}`,
      path: `/skills/${index}`,
      source: 'global',
      description: 'description',
    })),
  };
  const first = skillCatalog(catalogSources, 256);
  expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(256);
  expect(first.nextOffset).not.toBeNull();
  expect(skillCatalog(catalogSources, 256, first.nextOffset!).skills[0]?.name).not.toBe(
    first.skills[0]?.name,
  );
  expect(skillCatalog(catalogSources, 256, 100).skills).toEqual([]);
  catalogSources.skills[0]!.description = 'x'.repeat(1024);
  expect(skillCatalog(catalogSources, 256).skipped).toEqual(['skill-0']);
  sources.instructions = [{ path: 'a', text: 'x'.repeat(500), trusted: true, source: 'global' }];
  boundRules(sources, 256);
  expect(sources.instructions[0]?.truncated).toBe(true);
  expect(
    sourcePrompt(
      {
        ...sources,
        instructions: [{ path: 'bad', text: 'UNTRUSTED', trusted: false, source: 'external' }],
      },
      256,
    ),
  ).not.toContain('UNTRUSTED');
});
test('catalog budget includes final-page null and false fields at the exact byte boundary', () => {
  const entry = {
    name: 'example',
    description: 'x'.repeat(200),
    path: '/skill/SKILL.md',
    source: 'global',
  };
  const sources = { instructions: [], skills: [entry], mcpServers: [], hooks: [], origins: {} };
  const expected = {
    skills: [{ name: entry.name, description: entry.description }],
    nextOffset: null,
    truncated: false,
    skipped: [],
  };
  const bytes = Buffer.byteLength(JSON.stringify(expected));
  expect(skillCatalog(sources, bytes)).toEqual(expected);
  const smaller = skillCatalog(sources, bytes - 1);
  expect(smaller.skills).toEqual([]);
  expect(Buffer.byteLength(JSON.stringify(smaller))).toBeLessThanOrEqual(bytes - 1);
});
test('skill resources and bodies are bounded, resource trust is external, and path or symlink escapes fail', async () => {
  const opts = workspace('[profile.sources]\nskill_bytes=256');
  const path = skill(join(opts.home, 'skills'), 'example', 'Resource reader', 'x'.repeat(500));
  put(join(dirname(path), 'references/info.md'), 'RESOURCE');
  put(join(opts.root, 'outside.md'), 'OUTSIDE');
  symlinkSync(join(opts.root, 'outside.md'), join(dirname(path), 'escape.md'));
  const runtime = launch(opts);
  expect(
    outcome(await runtime.tools.invoke('skill_load', { name: 'example', resource: null })).result,
  ).toMatchObject({ truncated: true });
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
  expect(() => sourceFile(dirname(path), 256)).toThrow('regular');
});
test('profile-relative paths use their owning profile folder, while project config paths use .ovh', () => {
  const opts = workspace('default_profile="custom"');
  put(
    join(opts.home, 'profiles/custom/profile.toml'),
    'config_version=1\n[profile.sources]\ninstruction_paths=["rules.md"]\nskill_paths=["skills"]',
  );
  put(join(opts.home, 'profiles/custom/rules.md'), 'PROFILE_RELATIVE');
  skill(join(opts.home, 'profiles/custom/skills'), 'custom');
  expect(loadSources(configuration(opts), []).sources.instructions[0]?.text).toBe(
    'PROFILE_RELATIVE',
  );
  trust(opts);
  put(
    join(opts.cwd, '.ovh/config.toml'),
    'config_version=1\n[profile.sources]\ninstruction_paths=["rules.md"]',
  );
  put(join(opts.cwd, '.ovh/rules.md'), 'PROJECT_CONFIG_RELATIVE');
  expect(loadSources(configuration(opts), []).sources.instructions[0]?.text).toBe(
    'PROJECT_CONFIG_RELATIVE',
  );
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

test('startup logs malformed, missing, dangling, unreadable and truncated sources plus catalog omissions', () => {
  const opts = workspace(
    '[profile.sources]\ninstruction_paths=["directory"]\nskill_paths=["not-a-root"]\nrule_file_bytes=256\nrule_total_bytes=256\ncatalog_bytes=256',
  );
  mkdirSync(join(opts.home, 'directory'));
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
  for (const fragment of [
    'rule file byte limit',
    'directory',
    'not-a-root',
    'missing/SKILL.md',
    'dangling/SKILL.md',
    'bad/SKILL.md',
    'deferred, catalog byte limit',
  ])
    expect(text).toContain(fragment);
  expect(events).toHaveLength(runtime.sources.diagnostics!.length);
});
