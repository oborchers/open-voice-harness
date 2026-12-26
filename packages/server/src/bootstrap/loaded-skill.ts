import type { JsonValue, LoadedSkill, ResolvedSources } from '@ovh/core/contracts';
import { skillSummary } from '@ovh/tools';
import { filePath } from '../platform/tool-files';

/**
 * Tells which listed skill a call loads: `skill_load` by its name, `read` by the path of its
 * SKILL.md. Only a read from the start counts, so later pages of a long file stay plain reads.
 */
export function loadedSkill(sources: () => Pick<ResolvedSources, 'skills'>, cwd: string) {
  return (tool: string, input: JsonValue): LoadedSkill | undefined => {
    if (tool !== 'skill_load' && tool !== 'read') return;
    if (!input || typeof input !== 'object' || Array.isArray(input)) return;
    const { name, path, offset } = input;
    let wanted: (skill: ResolvedSources['skills'][number]) => boolean;
    if (tool === 'skill_load') wanted = (skill) => skill.name === name;
    else {
      if (typeof path !== 'string' || offset) return;
      const file = filePath(path, cwd);
      wanted = (skill) => skill.path === file;
    }
    const skill = sources().skills.find(wanted);
    return skill && { name: skill.name, summary: skillSummary(skill.description) };
  };
}
