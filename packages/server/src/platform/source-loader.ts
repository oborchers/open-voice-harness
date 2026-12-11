import { existsSync } from 'node:fs';
import type { ResolvedSources } from '@ovh/core/contracts';
import { absolute } from './runtime';
import { boundedText, sourceFile, truncationMarker } from './source-files';
import { sourceLocations } from './source-locations';
import type { SourceWorkspace } from './source-locations';
import { discoverAgents, discoverSkills } from './source-discovery';

export function sourceLayers(loaded: SourceWorkspace, skillBase: string) {
  const diagnostics: string[] = [];
  const options = loaded.config.values.profile.sources;
  if (options?.instruction_paths !== undefined)
    diagnostics.push('instruction_paths is deprecated and ignored; use the standard rule files');
  if (options?.catalog_bytes !== undefined)
    diagnostics.push(
      'catalog_bytes is deprecated and ignored; the complete skill catalog is included',
    );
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
      try {
        const rule = sourceFile(file, options?.rule_file_bytes ?? 32768);
        sources.instructions.push({ path: file, ...rule, source: location.name, trusted: true });
        if (rule.truncated) diagnostics.push(`${file}: truncated, rule file byte limit`);
      } catch (error) {
        diagnostics.push(`${file}: ${String(error)}`);
      }
    }
    for (const path of location.skills)
      sources.skills.push(...discoverSkills(path, location.name, diagnostics));
    sources.agentDefinitions = discoverAgents(location, diagnostics);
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
