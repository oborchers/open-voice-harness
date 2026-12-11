import { parse as parseYaml } from 'yaml';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ResolvedSources, RuntimeConfig, SkillSource } from '@ovh/core/contracts';
import { absolute } from './runtime';
import { boundedText, inside, sourceFile, truncationMarker } from './source-files';

type Sources = Omit<ResolvedSources, 'origins'>;
interface Location {
  name: string;
  base: string;
  rules: string[];
  skills: string[];
}
interface Loaded {
  cwd: string;
  home: string;
  config: { projectTrusted: boolean; values: RuntimeConfig };
}
const empty = (): Sources => ({ instructions: [], skills: [], hooks: [], mcpServers: [] });

/** Parse only the bounded YAML header. Bodies never enter the catalog. */
function metadata(text: string): { name: string; description: string } {
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
  if (header === undefined) throw new Error('Missing or oversized skill frontmatter');
  const fields: unknown = parseYaml(header, {
    schema: 'failsafe',
    maxAliasCount: 0,
    uniqueKeys: true,
  });
  if (!fields || typeof fields !== 'object' || Array.isArray(fields))
    throw new Error('Skill frontmatter must be a mapping');
  const { name, description } = fields as Record<string, unknown>;
  if (typeof name !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length > 64)
    throw new Error('Invalid skill name');
  if (typeof description !== 'string' || !description.trim() || description.length > 1024)
    throw new Error('Invalid skill description');
  return { name, description: description.trim() };
}
function discoverSkills(root: string, source: string, diagnostics: string[]): SkillSource[] {
  if (!existsSync(root)) return [];
  const skills: SkillSource[] = [];
  const entries = readdirSync(root, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const path = join(root, entry.name, 'SKILL.md');
    try {
      const safe = inside(root, path);
      const info = metadata(sourceFile(safe, 8192).text);
      if (info.name !== entry.name) throw new Error('Skill name must match directory');
      skills.push({ ...info, path: safe, source, trusted: true });
    } catch (error) {
      diagnostics.push(`${path}: ${String(error)}`);
    }
  }
  return skills;
}
function locations(loaded: Loaded): Location[] {
  const { cwd, home, config } = loaded;
  const result = [
    {
      name: 'global',
      base: home,
      rules: [join(home, 'AGENTS.md')],
      skills: [join(home, 'skills')],
    },
  ];
  if (config.projectTrusted)
    result.push({
      name: 'project',
      base: cwd,
      rules: [join(cwd, 'AGENTS.md')],
      skills: [join(cwd, '.ovh/skills')],
    });
  const options = config.values.profile.sources;
  // Relative explicit paths resolve from the configuration file that supplied that list.
  result.push({
    name: 'profile',
    base: home,
    rules: options?.instruction_paths ?? [],
    skills: options?.skill_paths ?? [],
  });
  return result;
}
export function sourceLayers(loaded: Loaded, bases: { instructions: string; skills: string }) {
  const diagnostics: string[] = [];
  const options = loaded.config.values.profile.sources;
  const layers = locations(loaded).map((location) => {
    const sources = empty();
    for (const path of location.rules) {
      const file = absolute(path, location.name === 'profile' ? bases.instructions : location.base);
      if (!existsSync(file)) continue;
      try {
        const rule = sourceFile(file, options?.rule_file_bytes ?? 32768);
        sources.instructions.push({ path: file, ...rule, source: location.name, trusted: true });
        if (rule.truncated) diagnostics.push(`${file}: truncated, rule file byte limit`);
      } catch (error) {
        diagnostics.push(`${file}: ${String(error)}`);
      }
    }
    for (const path of location.skills) {
      try {
        sources.skills.push(
          ...discoverSkills(
            absolute(path, location.name === 'profile' ? bases.skills : location.base),
            location.name,
            diagnostics,
          ),
        );
      } catch (error) {
        diagnostics.push(`${path}: ${String(error)}`);
      }
    }
    return { name: location.name, trusted: true, sources };
  });
  return { layers, diagnostics };
}
export function boundRules(sources: ResolvedSources, bytes: number): void {
  let remaining = bytes;
  sources.instructions = sources.instructions.flatMap((rule) => {
    if (remaining < Buffer.byteLength(truncationMarker)) {
      sources.diagnostics?.push(`${rule.path}: omitted, total rule byte limit`);
      return [];
    }
    const bounded = boundedText(rule.text, remaining);
    remaining -= Buffer.byteLength(bounded.text);
    if (bounded.truncated)
      sources.diagnostics?.push(`${rule.path}: truncated, total rule byte limit`);
    return [{ ...rule, ...bounded, truncated: rule.truncated === true || bounded.truncated }];
  });
}
