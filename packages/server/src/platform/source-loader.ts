import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { InstructionSnapshot, ResolvedSources, SkillSource } from '@ovh/core/contracts';
import { absolute, clock } from './runtime';
import { sourceFile } from './source-files';
import { sourceDisplayPath, sourceLocations } from './source-locations';
import type { SourceWorkspace } from './source-locations';
import { discoverAgents, discoverSkills } from './source-discovery';

const ruleNames = ['AGENTS.override.md', 'AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md'];

function ruleEntry(path: string) {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) ? 'present' : undefined;
  } catch (error) {
    // Let the reader diagnose inaccessible entries rather than fall through to a lower priority.
    return (error as NodeJS.ErrnoException).code === 'ENOTDIR' ? undefined : 'inaccessible';
  }
}

export function loadRules(loaded: SourceWorkspace) {
  const diagnostics: string[] = [];
  const instructions = new Map<string, ResolvedSources['instructions'][number]>();
  const levels: InstructionSnapshot['levels'] = [];
  for (const { name, ruleRoot } of sourceLocations(loaded)) {
    if (!ruleRoot) continue;
    const [winner, ...alternatives] = ruleNames
      .map((file) => {
        const path = join(ruleRoot, file);
        return { path, entry: ruleEntry(path) };
      })
      .filter(({ entry }) => entry !== undefined);
    const selected = winner?.path;
    const display = (path: string) => sourceDisplayPath(loaded, path, name);
    const file = selected ? { path: display(selected), loaded: false } : null;
    if (selected && file) {
      try {
        const rule = sourceFile(selected);
        instructions.delete(selected);
        instructions.set(selected, { path: selected, ...rule, source: name, trusted: true });
        file.loaded = true;
      } catch (error) {
        diagnostics.push(`${selected}: ${String(error)}`);
      }
    }
    levels.push({
      folder: display(ruleRoot),
      kind: name === 'global' ? 'global-rule' : 'project-rule',
      file,
      shadowed: alternatives
        .filter(({ entry }) => entry === 'present')
        .map(({ path }) => display(path)),
    });
  }
  return {
    snapshot: { loadedAt: clock.now(), levels } satisfies InstructionSnapshot,
    instructions: [...instructions.values()],
    diagnostics,
  };
}

export function sourceLayers(loaded: SourceWorkspace, skillBase: string) {
  const diagnostics: string[] = [];
  const skillPaths = new Map<SkillSource, string>();
  const options = loaded.config.values.profile.sources;
  const locations = sourceLocations(loaded);
  locations.push({
    name: 'profile',
    skills: (options?.skill_paths ?? []).map((path) => absolute(path, skillBase)),
    agents: [],
  });
  const layers = locations.map((location) => {
    const sources: Omit<ResolvedSources, 'origins'> = {
      instructions: [],
      skills: [],
      hooks: [],
      mcpServers: [],
      agentDefinitions: [],
    };
    for (const path of location.skills) {
      for (const { skill, installed } of discoverSkills(path, location.name, diagnostics)) {
        sources.skills.push(skill);
        skillPaths.set(skill, sourceDisplayPath(loaded, installed, location.name, path));
      }
    }
    sources.agentDefinitions = discoverAgents(location, diagnostics);
    return { name: location.name, trusted: true, sources };
  });
  return { layers, diagnostics, skillPaths };
}
