import type { JsonValue, ResolvedSources } from '@ovh/core/contracts';
import type { Tools } from './registry';
import { definition } from './builtins';

export function skillCatalog(sources: ResolvedSources, bytes: number, offset = 0) {
  const skills: { name: string; description: string }[] = [];
  let index = offset;
  const skipped: string[] = [];
  for (; index < sources.skills.length; index++) {
    const { name, description } = sources.skills[index]!;
    const skill = { name, description };
    const hasMore = index + 1 < sources.skills.length;
    const page = {
      skills: [...skills, skill],
      nextOffset: hasMore ? index + 1 : null,
      truncated: hasMore,
      skipped,
    };
    if (new TextEncoder().encode(JSON.stringify(page)).length > bytes) {
      if (skills.length) break;
      // A single oversized entry cannot fit this page. Report its name and advance.
      skipped.push(skill.name);
      break;
    }
    skills.push(skill);
  }
  const next = index + (skipped.length ? 1 : 0);
  return {
    skills,
    nextOffset: next < sources.skills.length ? next : null,
    truncated: next < sources.skills.length || skipped.length > 0,
    skipped,
  };
}
export function skillTools(
  tools: Tools,
  sources: ResolvedSources,
  options: {
    catalogBytes: number;
    load: (skill: ResolvedSources['skills'][number], resource: string | null) => Promise<JsonValue>;
  },
): void {
  tools.registerTool(
    definition(
      'skills_list',
      'List a bounded page of skill metadata. Use nextOffset for the next page.',
      { offset: { type: 'integer', minimum: 0 } },
    ),
    (input) => {
      const { offset } = input as { offset: number };
      const catalog = skillCatalog(sources, options.catalogBytes, offset);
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
/** Caller brands only this composition of trusted rules and metadata at the core boundary. */
export function sourcePrompt(sources: ResolvedSources, catalogBytes: number): string {
  return [
    ...sources.instructions.filter((rule) => rule.trusted).map((rule) => rule.text),
    JSON.stringify({
      rule_sources_truncated:
        sources.instructions.some((rule) => rule.truncated) ||
        sources.diagnostics?.some((entry) => entry.includes('total rule byte limit')) === true,
      skill_catalog: skillCatalog(sources, catalogBytes),
    }),
  ].join('\n');
}
