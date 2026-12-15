import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import type { ResolvedSources, RuleFiles, SkillSource } from '@ovh/core/contracts';
import { absolute } from './runtime';
import { sourceFile } from './source-files';
import { sourceDisplayPath, sourceLocations } from './source-locations';
import type { SourceWorkspace } from './source-locations';
import { discoverAgents, discoverSkills } from './source-discovery';

const ruleNames = ['AGENTS.override.md', 'AGENTS.md', 'CLAUDE.md', '.claude/CLAUDE.md'];

function ruleEntryExists(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch (error) {
    // Let the reader diagnose inaccessible entries rather than fall through to a lower priority.
    return (error as NodeJS.ErrnoException).code !== 'ENOTDIR';
  }
}

export function sourceLayers(loaded: SourceWorkspace, skillBase: string) {
  const diagnostics: string[] = [];
  const ruleFiles: RuleFiles = [];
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
    const root = location.ruleRoot;
    const file = root ? ruleNames.map((name) => join(root, name)).find(ruleEntryExists) : undefined;
    if (file) {
      const status: RuleFiles[number] = {
        path: sourceDisplayPath(loaded, file, location.name),
        kind: location.name === 'global' ? 'global-rule' : 'project-rule',
        loaded: false,
      };
      ruleFiles.push(status);
      try {
        const rule = sourceFile(file);
        sources.instructions.push({ path: file, ...rule, source: location.name, trusted: true });
        status.loaded = true;
      } catch (error) {
        diagnostics.push(`${file}: ${String(error)}`);
      }
    }
    for (const path of location.skills) {
      for (const { skill, installed } of discoverSkills(path, location.name, diagnostics)) {
        sources.skills.push(skill);
        skillPaths.set(skill, sourceDisplayPath(loaded, installed, location.name, path));
      }
    }
    sources.agentDefinitions = discoverAgents(location, diagnostics);
    return { name: location.name, trusted: true, sources };
  });
  return { layers, diagnostics, ruleFiles, skillPaths };
}
