import type {
  EffectiveConfig,
  ResolvedSources,
  SkillSettingsInput,
  SkillSnapshot,
} from '@ovh/core/contracts';
import { resolveSources } from '@ovh/tools';
import { skillDiscoveries } from '../platform/source-loader';
import { clock } from '../platform/runtime';
import { skillPreferences } from './skill-preferences';

type Workspace = {
  cwd: string;
  home: string;
  config: EffectiveConfig;
  sharedSkillConfig?: EffectiveConfig;
};

function discover(
  loaded: Workspace,
  preferences: ReturnType<ReturnType<typeof skillPreferences>['resolve']>,
) {
  const { selection } = preferences;
  const discoveries = skillDiscoveries(
    loaded,
    selection.skill_sources.value,
    selection.skill_paths.value,
  );
  const { profile } = loaded.config.values;
  const { skills, origins } = resolveSources(
    discoveries.map(({ root, skills }) => ({
      name: root.scope,
      trusted: true,
      sources: {
        instructions: [],
        skills: skills.map(({ skill }) => skill),
        hooks: [],
        mcpServers: [],
      },
    })),
    profile,
  );
  const selected = new Set(skills);
  const entries = new Map<string, SkillSnapshot['entries'][number]>();
  const installed = new Map<ResolvedSources['skills'][number], string>();
  discoveries.forEach(({ skills }, root) => {
    for (const { skill, installedPath, linked } of skills) {
      installed.set(skill, installedPath);
      entries.set(skill.path, {
        name: skill.name,
        description: skill.description,
        installedPath,
        resolvedPath: skill.path,
        linked,
        root,
        status: selected.has(skill)
          ? 'selected'
          : profile.skills?.includes(skill.name) === false
            ? 'filtered'
            : 'shadowed',
      });
    }
  });
  const roots = discoveries.map(({ root }) => root);
  return {
    ...preferences,
    snapshot: {
      loadedAt: clock.now(),
      roots,
      entries: [...entries.values()],
    } satisfies SkillSnapshot,
    catalog: { skills, origins },
    files: skills.map((skill) => ({
      path: installed.get(skill)!,
      kind: 'skill' as const,
      loaded: true,
    })),
    diagnostics: roots.flatMap(({ diagnostics }) => diagnostics),
  };
}

export function workspaceSkills(loaded: Workspace) {
  const preferences = skillPreferences(loaded);
  let current = discover(loaded, preferences.resolve(preferences.read()));
  return {
    current: () => current,
    reload(input?: SkillSettingsInput) {
      const stored = preferences.read();
      const change = input && preferences.change(input, stored);
      const next = discover(loaded, preferences.resolve(change?.values ?? stored));
      change?.save();
      current = next;
      return next;
    },
  };
}

export function withSkills(
  sources: ResolvedSources,
  { catalog, diagnostics }: ReturnType<ReturnType<typeof workspaceSkills>['current']>,
): ResolvedSources {
  return {
    ...sources,
    skills: catalog.skills,
    origins: { ...sources.origins, ...catalog.origins },
    diagnostics: [...diagnostics, ...(sources.diagnostics ?? [])],
  };
}
