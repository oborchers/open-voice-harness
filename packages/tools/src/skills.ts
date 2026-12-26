import type {
  JsonValue,
  ResolvedSources,
  SkillLoadInput,
  SkillsListInput,
} from '@ovh/core/contracts';
import {
  searchHits,
  skillHitsBesideTools,
  skillNamesPage,
  skillSummaryChars,
} from './context-limits';
import { rankTools } from './mcp-ranking';
import type { Tools } from './registry';
import { builtinDefinitions } from './generated/builtins';

type Skills = ResolvedSources['skills'];

/** The overview is short, so a model has to know that there is more to read. */
export const skillSearchHint =
  'Each skill is listed with one short sentence and may cover more than it says. Before you say that something cannot be done, or when several skills sound alike, call skills_list with a query to read their full descriptions.';

/** The first sentence of a description, cut between two words when it is too long. */
export function shortSentence(description: string): string {
  const flat = description.replace(/\s+/g, ' ').trim();
  const sentence = /^.+?(?:[.!?](?= \p{Lu}|$)|[。！？])/u.exec(flat)?.[0] ?? flat;
  const characters = Array.from(sentence);
  if (characters.length <= skillSummaryChars) return sentence;
  const start = characters.slice(0, skillSummaryChars).join('');
  const space = start.lastIndexOf(' ');
  // Text without spaces, as in Chinese, has no other place to cut.
  const kept =
    space > 0 ? start.slice(0, space) : characters.slice(0, skillSummaryChars - 1).join('');
  return `${kept.replace(/[\s,;:(]+$/, '')}…`;
}

export function skillCatalog(sources: Pick<ResolvedSources, 'skills'>) {
  return {
    skills: sources.skills.map(({ name, description }) => ({
      name,
      description: shortSentence(description),
    })),
  };
}

/** Best first, by the ranking of the tool search, with the full descriptions. */
function rankSkills(skills: Skills, words: string) {
  return rankTools(
    skills.map(({ name, description }) => ({
      name,
      server: '',
      tool: name,
      fields: [],
      text: description,
    })),
    words,
  ).map(({ name, text }) => ({ name, description: text }));
}

/** The skills that fit a search for tools, so that a model finds either with one search. */
export function skillHits(tools: Tools, sources: () => Pick<ResolvedSources, 'skills'>) {
  return (query: string) =>
    tools.definitions().some(({ name }) => name === 'skill_load')
      ? rankSkills(sources().skills, query)
          .slice(0, skillHitsBesideTools)
          .map((skill) => ({ ...skill, call: 'skill_load' }))
      : [];
}

/** With words: the best matches with their full descriptions. Without: the names, page by page. */
function listSkills(skills: Skills, { query, offset = 0 }: SkillsListInput) {
  const words = query?.trim();
  const found = words ? rankSkills(skills, words) : skills.map(({ name }) => name);
  const end = offset + (words ? searchHits : skillNamesPage);
  const page = found.slice(offset, end);
  const next = words
    ? 'No skill matches these words. Search again with other words, in the language of the skill descriptions, or omit query to list the names.'
    : 'These are names only. Search with a query to read descriptions.';
  return {
    total: found.length,
    [words ? 'skills' : 'names']: page,
    nextOffset: end < found.length ? end : null,
    ...(words && found.length ? {} : { next }),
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
    (input) => Promise.resolve(listSkills(sources().skills, input as unknown as SkillsListInput)),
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
          skills: sources.skills.map(({ name, description, path }) => ({
            name,
            description: shortSentence(description),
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
    ...(sources.skills.length ? [skillSearchHint] : []),
    sourceMetadata(sources),
  ].join('\n');
}
