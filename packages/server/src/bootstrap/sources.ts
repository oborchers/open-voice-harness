import type { EffectiveConfig } from '@ovh/core/contracts';
import { resolveSources, sourcePrompt, skillCatalog } from '@ovh/tools';
import type { SourceLayer } from '@ovh/tools';
import { mcpSources } from './mcp-sources';
import { sourceLayers, boundRules } from '../platform/source-loader';

function originBase(
  loaded: { cwd: string; home: string; config: EffectiveConfig },
  field: string,
): string {
  const origin = loaded.config.origins[`profile.sources.${field}`];
  const parts = origin?.split(':');
  if (parts?.[0] === 'profile') {
    const root = parts[1] === 'project' ? `${loaded.cwd}/.ovh` : loaded.home;
    return `${root}/profiles/${parts[2]!}`;
  }
  return origin === 'project' ? `${loaded.cwd}/.ovh` : loaded.home;
}
export function loadSources(
  loaded: { cwd: string; home: string; config: EffectiveConfig },
  hooks: SourceLayer[],
) {
  const discovered = sourceLayers(loaded, {
    instructions: originBase(loaded, 'instruction_paths'),
    skills: originBase(loaded, 'skill_paths'),
  });
  const mcp = mcpSources(loaded);
  const sources = resolveSources(
    [
      ...discovered.layers,
      ...hooks,
      {
        name: 'mcp',
        trusted: true,
        sources: { instructions: [], skills: [], hooks: [], mcpServers: mcp.servers },
      },
    ],
    loaded.config.values.profile,
  );
  for (const server of sources.mcpServers)
    sources.origins[`mcpServers.${server.name}`] = server.source;
  sources.diagnostics = [...discovered.diagnostics, ...mcp.diagnostics];
  const options = loaded.config.values.profile.sources;
  boundRules(sources, options?.rule_total_bytes ?? 65536);
  const catalogBytes = options?.catalog_bytes ?? 8192;
  const names = new Set(skillCatalog(sources, catalogBytes).skills.map((skill) => skill.name));
  for (const skill of sources.skills) {
    if (!names.has(skill.name))
      sources.diagnostics.push(`${skill.name}: deferred, catalog byte limit`);
  }
  const prompt = sourcePrompt(sources, catalogBytes);
  return { sources, prompt };
}
