import { AsyncLocalStorage } from 'node:async_hooks';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import type {
  InstructionSnapshot,
  NativeSkillSource,
  ResolvedSources,
  SkillSnapshot,
} from '@ovh/core/contracts';
import { clock } from './runtime';
import { sourceFile } from './source-files';
import { sourceDisplayPath, sourceLocations } from './source-locations';
import type { SkillRoot, SourceWorkspace } from './source-locations';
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

export function skillDiscoveries(
  loaded: SourceWorkspace,
  enabled: readonly NativeSkillSource[],
  paths: readonly string[],
) {
  const roots: SkillRoot[] = [
    ...sourceLocations(loaded).flatMap(({ skills }) => skills),
    ...paths.map((path) => ({ path, kind: 'explicit', scope: 'profile' }) as const),
  ];
  return roots.map((root) => {
    const diagnostics: string[] = [];
    const result =
      root.native && !enabled.includes(root.native)
        ? null
        : discoverSkills(root.path, root.scope, diagnostics);
    let status: SkillSnapshot['roots'][number]['status'] = 'disabled';
    if (result) status = result.present ? 'ready' : 'missing';
    if (diagnostics.length) status = 'error';
    return {
      root: { ...root, status, diagnostics },
      skills: (result?.skills ?? []).map(({ skill, installed }) => {
        const displayPath = sourceDisplayPath(loaded, installed, root.scope, root.path);
        return {
          skill,
          linked: skill.path !== installed,
          installedPath: displayPath.startsWith('…/') ? installed : displayPath,
          displayPath,
        };
      }),
    };
  });
}
export function agentLayers(loaded: SourceWorkspace) {
  const diagnostics: string[] = [];
  const layers = sourceLocations(loaded).map((location) => ({
    name: location.name,
    trusted: true,
    sources: {
      instructions: [],
      skills: [],
      hooks: [],
      mcpServers: [],
      agentDefinitions: discoverAgents(location, diagnostics),
    },
  }));
  return { layers, diagnostics };
}

/** Carries the accepted skill selection through the asynchronous model and tool loop. */
export function skillExecutionContext<T>() {
  const sources = new AsyncLocalStorage<T>();
  return {
    current: () => sources.getStore(),
    capture:
      (snapshot: T) =>
      <R>(work: () => R): R =>
        sources.run(snapshot, work),
  };
}
