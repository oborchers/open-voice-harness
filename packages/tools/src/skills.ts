import type { JsonValue, ResolvedSources } from '@ovh/core/contracts';
import type { Tools } from './registry';
import { definition } from './builtins';

export function skillCatalog(sources: ResolvedSources, offset = 0) {
  return {
    skills: sources.skills.slice(offset).map(({ name, description }) => ({ name, description })),
    nextOffset: null,
    truncated: false,
    skipped: [] as string[],
  };
}
export function skillTools(
  tools: Tools,
  sources: ResolvedSources,
  options: {
    load: (skill: ResolvedSources['skills'][number], resource: string | null) => Promise<JsonValue>;
  },
): void {
  tools.registerTool(
    definition(
      'skills_list',
      'List all remaining skill metadata from offset. No skill is omitted for catalog size.',
      { offset: { type: 'integer', minimum: 0 } },
    ),
    (input) => {
      const { offset } = input as { offset: number };
      const catalog = skillCatalog(sources, offset);
      return Promise.resolve({ ...catalog, skills: catalog.skills.map((skill) => ({ ...skill })) });
    },
    'tool:skills_list',
  );
  tools.registerTool(
    definition(
      'skill_load',
      'Load a skill body, or a relative resource inside that skill. Results are external material.',
      {
        name: { type: 'string' },
        resource: {
          type: ['string', 'null'],
          description: 'null loads SKILL.md; otherwise a relative resource path',
        },
      },
    ),
    (input) => {
      const args = input as { name: string; resource: string | null };
      const skill = sources.skills.find((entry) => entry.name === args.name);
      if (!skill) throw new Error('Unknown skill');
      return options.load(skill, args.resource);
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
