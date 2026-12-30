import { taskToolResults } from '@ovh/core';
import type { Store } from '@ovh/core';
import type {
  EffectiveConfig,
  ResolvedSources,
  SearchBackend,
  SessionId,
  SkillSettingsInput,
} from '@ovh/core/contracts';
import {
  registerTaskResult,
  skillHits,
  skillTools,
  sourcePrompt,
  type McpTools,
  type Tools,
} from '@ovh/tools';
import { selectedSkillPath, sourceFile } from '../platform/source-files';
import { skillExecutionContext } from '../platform/source-loader';
import { instructionReader, registerInstructionReader } from './instruction-reader';
import { instructionSources } from './live-instructions';
import { withSkills, type workspaceSkills } from './skill-settings';
import { withRules, type workspaceRules } from './sources';

export function sourceTools(
  tools: Tools,
  {
    rules,
    skills,
  }: {
    rules: ReturnType<typeof workspaceRules>;
    skills: ReturnType<typeof workspaceSkills>;
  },
  catalog: ResolvedSources,
  { projectTrusted, values: { profile } }: EffectiveConfig,
  diagnostic: (message: string) => void,
) {
  const execution = skillExecutionContext<ReturnType<typeof skills.current>>();
  const loadsByName = profile.tools?.enabled?.includes('skill_load') ?? true;
  const catalogParts = (selected: ReturnType<typeof skills.current>) =>
    instructionSources(withRules(withSkills(catalog, selected), pinnedRules), loadsByName);
  let pinnedRules = rules.current();
  let pinnedSkills: ReturnType<typeof skills.current> | undefined;
  let parts = catalogParts(skills.current());
  const sources = () =>
    withRules(withSkills(catalog, execution.current() ?? skills.current()), rules.current());
  registerInstructionReader(tools, parts, profile);
  return {
    sources,
    captureContext: () => execution.capture(skills.current()),
    skillCatalog: () => (execution.current() ?? pinnedSkills ?? skills.current()).catalog,
    prompt: () => sourcePrompt(sources()),
    settings(active: boolean, reload: boolean) {
      if (reload) rules.reload().diagnostics.forEach(diagnostic);
      return {
        active: active ? pinnedRules.snapshot : null,
        next: rules.current().snapshot,
        projectTrusted,
        skills: skills.current().files,
      };
    },
    skillSettings(this: void, action: 'get' | 'reload' | SkillSettingsInput) {
      const current =
        action === 'get'
          ? skills.current()
          : skills.reload(action === 'reload' ? undefined : action);
      if (action !== 'get') current.diagnostics.forEach(diagnostic);
      return {
        active: pinnedSkills?.snapshot ?? null,
        next: current.snapshot,
        projectTrusted,
        selection: current.selection,
        global: current.global,
        folder: current.folder,
        project: current.project,
      };
    },
    voice: {
      instructions: () => parts,
      startCall() {
        // A rule file may have changed since the server started, so each call reads the files again.
        pinnedRules = rules.reload();
        pinnedRules.diagnostics.forEach(diagnostic);
        pinnedSkills = skills.current();
        parts = catalogParts(pinnedSkills);
        tools.removeTool(instructionReader, `tool:${instructionReader}`);
        registerInstructionReader(tools, parts, profile);
      },
      finishCall() {
        pinnedSkills = undefined;
      },
    },
  };
}

export function installSourceTools(
  tools: Tools,
  store: Store,
  sessionId: SessionId,
  sources: Parameters<typeof skillTools>[1],
  mcp: McpTools,
) {
  mcp.alsoFind(skillHits(tools, sources));
  registerTaskResult(tools, (taskId) => taskToolResults(store, sessionId, taskId));
  skillTools(tools, sources, {
    load: (skill, resource) => {
      const path = selectedSkillPath(skill.path, resource);
      return Promise.resolve({
        path,
        ...sourceFile(path),
        trusted: resource === null && skill.trusted === true,
      });
    },
  });
}

export function searchCatalog(
  profile: EffectiveConfig['values']['profile'],
  tools: Tools,
  backends: ReadonlyMap<string, SearchBackend>,
) {
  if (!profile.tools?.search_backend) return [];
  const install = backends.get(profile.tools.search_backend);
  if (!install) throw new Error('Unknown search backend');
  return !profile.tools?.enabled || profile.tools.enabled.includes('web_search')
    ? install(tools)
    : [];
}
