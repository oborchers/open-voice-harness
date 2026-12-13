import { existsSync } from 'node:fs';
import type { ResolvedSources, RuleFiles } from '@ovh/core/contracts';
import { absolute } from './runtime';
import { sourceFile } from './source-files';
import { sourceLocations } from './source-locations';
import type { SourceWorkspace } from './source-locations';
import { discoverAgents, discoverSkills } from './source-discovery';

export function sourceLayers(loaded: SourceWorkspace, skillBase: string) {
  const diagnostics: string[] = [];
  const ruleFiles: RuleFiles = [];
  const options = loaded.config.values.profile.sources;
  const locations = sourceLocations(loaded);
  locations.push({
    name: 'profile',
    rules: [],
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
    for (const file of location.rules) {
      if (!existsSync(file)) continue;
      const status: RuleFiles[number] = {
        path: file,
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
    for (const path of location.skills)
      sources.skills.push(...discoverSkills(path, location.name, diagnostics));
    sources.agentDefinitions = discoverAgents(location, diagnostics);
    return { name: location.name, trusted: true, sources };
  });
  return { layers, diagnostics, ruleFiles };
}
