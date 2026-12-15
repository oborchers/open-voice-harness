import type { EffectiveConfig, InstructionSnapshot, ResolvedSources } from '@ovh/core/contracts';
import { resolveSources, sourcePrompt } from '@ovh/tools';
import type { SourceLayer } from '@ovh/tools';
import { mcpSources } from './mcp-sources';
import { loadRules, sourceLayers } from '../platform/source-loader';

type Workspace = { cwd: string; home: string; config: EffectiveConfig };
type LoadedRules = ReturnType<typeof loadRules>;

export function workspaceRules(loaded: Workspace) {
  let current = loadRules(loaded);
  return {
    current: () => current,
    reload() {
      current = loadRules(loaded);
      return current;
    },
  };
}

export function withRules(sources: ResolvedSources, rules: LoadedRules): ResolvedSources {
  const origins = { ...sources.origins };
  for (const { path, source } of rules.instructions) origins[`instructions.${path}`] = source;
  return {
    ...sources,
    instructions: rules.instructions,
    origins,
    diagnostics: [...rules.diagnostics, ...(sources.diagnostics ?? [])],
  };
}

export function selectedRuleFiles(snapshot: InstructionSnapshot) {
  return snapshot.levels.flatMap(({ kind, file }) => (file ? [{ kind, ...file }] : []));
}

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
export function loadSources(loaded: Workspace, hooks: SourceLayer[], rules = loadRules(loaded)) {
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
  const skillFiles = sources.skills.map((skill) => ({
    path: discovered.skillPaths.get(skill)!,
    kind: 'skill' as const,
    loaded: true,
  }));
  const resolved = withRules(sources, rules);
  return {
    sources: resolved,
    catalog: sources,
    prompt: sourcePrompt(resolved),
    skillFiles,
    ruleFiles: [...selectedRuleFiles(rules.snapshot), ...skillFiles],
  };
}
