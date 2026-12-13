import type { EffectiveConfig, RuleFiles } from '@ovh/core/contracts';
import { resolveSources, sourcePrompt } from '@ovh/tools';
import type { SourceLayer } from '@ovh/tools';
import { mcpSources } from './mcp-sources';
import { sourceLayers } from '../platform/source-loader';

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
  const discovered = sourceLayers(loaded, originBase(loaded, 'skill_paths'));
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
  for (const [name, agent] of Object.entries(loaded.config.values.profile.agents ?? {})) {
    if (agent.translate_sources)
      sources.diagnostics.push(
        `${name}: translate_sources enables Codex source overrides; native harness settings may be replaced`,
      );
  }
  const prompt = sourcePrompt(sources);
  const ruleFiles: RuleFiles = [
    ...discovered.ruleFiles,
    ...sources.skills.map((skill) => ({
      path: discovered.skillPaths.get(skill)!,
      kind: 'skill' as const,
      loaded: true,
    })),
  ];
  return { sources, prompt, ruleFiles };
}
