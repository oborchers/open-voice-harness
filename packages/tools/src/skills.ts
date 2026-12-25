import type {
  JsonValue,
  ResolvedSources,
  SkillLoadInput,
  SkillsListInput,
} from '@ovh/core/contracts';
import type { Tools } from './registry';
import { builtinDefinitions } from './generated/builtins';

export function skillCatalog(sources: Pick<ResolvedSources, 'skills'>, offset = 0) {
  return {
    skills: sources.skills.slice(offset).map(({ name, description }) => ({ name, description })),
    nextOffset: null,
    truncated: false,
    skipped: [] as string[],
  };
}
export function skillTools(
  tools: Tools,
  sources: () => Pick<ResolvedSources, 'skills'>,
  options: {
    load: (skill: ResolvedSources['skills'][number], resource: string | null) => Promise<JsonValue>;
  },
): void {
  tools.registerTool(
    builtinDefinitions.find(({ name }) => name === 'skills_list')!,
    (input) => {
      const { offset } = input as unknown as SkillsListInput;
      const catalog = skillCatalog(sources(), offset);
      return Promise.resolve({ ...catalog, skills: catalog.skills.map((skill) => ({ ...skill })) });
    },
    'tool:skills_list',
  );
  tools.registerTool(
    builtinDefinitions.find(({ name }) => name === 'skill_load')!,
    (input) => {
      const args = input as unknown as SkillLoadInput;
      const skill = sources().skills.find((entry) => entry.name === args.name);
      if (!skill) throw new Error('Unknown skill');
      return options.load(skill, args.resource ?? null);
    },
    'tool:skill_load',
  );
}
export function sourceMetadata(
  sources: ResolvedSources,
  options?: { includeSkillPaths: boolean },
): string {
  const catalog = skillCatalog(sources);
  return JSON.stringify({
    skill_catalog: options?.includeSkillPaths
      ? {
          ...catalog,
          skills: sources.skills.map(({ name, description, path }) => ({
            name,
            description,
            path,
          })),
        }
      : catalog,
    agent_catalog: (sources.agentDefinitions ?? [])
      .filter((entry) => entry.trusted)
      .map(({ name, description, path, format }) => ({ name, description, path, format })),
  });
}

/** Caller brands only this composition of trusted rules and metadata at the core boundary. */
export function sourcePrompt(sources: ResolvedSources): string {
  return [
    ...sources.instructions.filter((rule) => rule.trusted).map((rule) => rule.text),
    sourceMetadata(sources),
  ].join('\n');
}
