import type { ResolvedSources, RuntimeConfig } from '@ovh/core/contracts';

export interface SourceLayer {
  name: string;
  trusted: boolean;
  sources: Omit<ResolvedSources, 'origins'>;
}
/** Pure seam for future filesystem/MCP loaders. Callers explicitly mark trusted layers. */
export function resolveSources(
  layers: SourceLayer[],
  profile: RuntimeConfig['profile'],
): ResolvedSources {
  const result: ResolvedSources = {
    instructions: [],
    skills: [],
    mcpServers: [],
    hooks: [],
    origins: {},
  };
  const rules = new Map<string, ResolvedSources['instructions'][number]>();
  const skills = new Map<string, ResolvedSources['skills'][number]>();
  const servers = new Map<string, ResolvedSources['mcpServers'][number]>();
  const definitions = new Map<string, NonNullable<ResolvedSources['agentDefinitions']>[number]>();
  for (const layer of layers.filter((layer) => layer.trusted)) {
    for (const rule of layer.sources.instructions.filter((rule) => rule.trusted)) {
      rules.delete(rule.path);
      rules.set(rule.path, rule);
      result.origins[`instructions.${rule.path}`] = layer.name;
    }
    for (const skill of layer.sources.skills) {
      if (profile.skills && !profile.skills.includes(skill.name)) continue;
      skills.set(skill.name, skill);
      result.origins[`skills.${skill.name}`] = layer.name;
    }
    for (const server of layer.sources.mcpServers) {
      if (profile.mcp_servers && !profile.mcp_servers.includes(server.name)) continue;
      servers.set(server.name, server);
      result.origins[`mcpServers.${server.name}`] = layer.name;
    }
    for (const entry of layer.sources.agentDefinitions ?? []) {
      if (!entry.trusted) continue;
      definitions.set(`${entry.format}:${entry.name}`, entry);
      result.origins[`agentDefinitions.${entry.format}:${entry.name}`] = layer.name;
    }
    result.hooks.push(...layer.sources.hooks);
    if (layer.sources.hooks.length) result.origins['hooks'] = layer.name;
  }
  return {
    ...result,
    instructions: [...rules.values()],
    skills: [...skills.values()],
    mcpServers: [...servers.values()],
    agentDefinitions: [...definitions.values()],
  };
}
