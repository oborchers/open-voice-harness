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
  skillWhenChars,
} from './context-limits';
import { rankTools } from './mcp-ranking';
import type { Tools } from './registry';
import { builtinDefinitions } from './generated/builtins';

type Skills = ResolvedSources['skills'];

/** The overview is short, so a model has to know that there is more to read. */
export const skillSearchHint =
  'Each skill is listed with a short summary and may cover more than it says. Before you say that something cannot be done, or when several skills sound alike, call skills_list with a query to read their full descriptions.';

/**
 * How a description usually starts the sentence that says when its skill applies. Many say it only
 * after what the skill does, and without it a model does not know that there is something to load.
 */
const whenStarts = /^(?:Use|Applies|Triggers|Verwende|Verwenden|Nutze|Nutzen)\b/u;

/** Cut between two words when it is too long. */
function cut(sentence: string, limit: number): string {
  const characters = Array.from(sentence);
  if (characters.length <= limit) return sentence;
  const start = characters.slice(0, limit).join('');
  const space = start.lastIndexOf(' ');
  // Text without spaces, as in Chinese, has no other place to cut.
  const kept = space > 0 ? start.slice(0, space) : characters.slice(0, limit - 1).join('');
  return `${kept.replace(/[\s,;:(]+$/, '')}…`;
}

/** The first sentence of a description, and the one that says when the skill applies. */
export function skillSummary(description: string): string {
  const flat = description.replace(/\s+/g, ' ').trim();
  const [first = '', ...rest] = flat.split(/(?<=[.!?])(?= \p{Lu})|(?<=[。！？])/u);
  if (whenStarts.test(first)) return cut(first, skillWhenChars);
  const when = rest
    .map((sentence) => sentence.trim())
    .find((sentence) => whenStarts.test(sentence));
  const summary = cut(first, skillSummaryChars);
  return when ? `${summary} ${cut(when, skillWhenChars)}` : summary;
}

export function skillCatalog(sources: Pick<ResolvedSources, 'skills'>) {
  return {
    skills: sources.skills.map(({ name, description }) => ({
      name,
      description: skillSummary(description),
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
            description: skillSummary(description),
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
