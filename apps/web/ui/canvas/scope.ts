import { topicKey, topicsInUse, type Decision, type Document as Sheet } from '@ovh/core/contracts';
import { needsAnswer } from './model';

/** A part of the open questions: one area, or one topic with or without an area. */
export interface Scope {
  area?: string | undefined;
  /** Empty for what has no topic. Absent for a whole area. */
  topic?: string | undefined;
}

/** Where one decision stands. */
export interface Placed {
  area: string | undefined;
  topic: string;
}

export interface Group {
  scope: Scope;
  name: string;
  /** How many of them wait for the user. */
  count: number;
}

interface AreaGroup extends Group {
  topics: Group[];
}

export interface Overview {
  areas: AreaGroup[];
  /** Topics that no area holds. */
  topics: Group[];
}

/** A scope without area and topic holds everything that no area holds. */
export const scopeName = ({ area, topic }: Scope): string =>
  topic === undefined ? (area ?? 'Other') : topic || 'Other';

const key = (name: string | undefined) => (name === undefined ? undefined : topicKey(name));

/** What the overview counts: a decision or a sheet. */
export interface Thing {
  id: string;
  area?: string | undefined;
  topic?: string | undefined;
  created_at: string;
  /** Whether it waits for the user. */
  waiting: boolean;
}

export function things(decisions: Decision[], sheets: Sheet[], now: number): Thing[] {
  return [
    ...decisions.map((decision) => {
      const { id, created_at, content } = decision;
      const { area, topic } = content;
      return { id, created_at, area, topic, waiting: needsAnswer(decision, now) };
    }),
    ...sheets.map(({ id, created_at, area, topic }) => ({
      id,
      created_at,
      area,
      topic,
      waiting: true,
    })),
  ];
}

const oldestFirst = (all: Thing[]) =>
  [...all].sort((a, b) => a.created_at.localeCompare(b.created_at));

/** Where a thing belongs. Without an area it takes the one that its topic was last used with. */
export function placing(all: Thing[]) {
  const topics = topicsInUse(oldestFirst(all));
  return ({ area, topic = '' }: Thing): Placed => ({
    area: area ?? (topic ? topics.get(topicKey(topic))?.area : undefined),
    topic,
  });
}

/**
 * The overview with a line for every area and topic that only holds something to read, so that it
 * can be chosen. Nothing waits there, so no number changes.
 */
export function withTexts(value: Overview, texts: readonly Placed[]): Overview {
  const areas = value.areas.map((area) => ({ ...area, topics: [...area.topics] }));
  const topics = [...value.topics];
  for (const { area, topic } of texts) {
    let parent = areas.find((one) => key(one.name) === key(area));
    if (area !== undefined && !parent) {
      parent = { scope: { area }, name: area, count: 0, topics: [] };
      areas.push(parent);
    }
    const list = parent?.topics ?? topics;
    if (list.some((one) => key(one.scope.topic) === key(topic))) continue;
    const scope = { area: parent?.name, topic };
    list.push({ scope, name: scopeName(scope), count: 0 });
  }
  return { areas, topics };
}

/** Up to this many topics in all, every one of them stays in sight. */
const few = 5;
/** How many topics of the chosen part are listed before the rest is asked for. */
const most = 7;

/** With many topics only the chosen part shows its own. */
export const crowded = ({ areas, topics }: Overview): boolean =>
  areas.reduce((sum, area) => sum + area.topics.length, topics.length) > few;

/** Whether what no area holds stands together under one line, "Other". */
export const gathered = (value: Overview): boolean => !!value.areas.length && crowded(value);

/**
 * The topics that are listed at once: the chosen one, then those with something that waits, and
 * each in its own place.
 */
export function capped(topics: Group[], scope: Scope | undefined): Group[] {
  const rank = (group: Group) => (scope && sameScope(scope, group.scope) ? 0 : group.count ? 1 : 2);
  const listed = new Set([...topics].sort((a, b) => rank(a) - rank(b)).slice(0, most));
  return topics.filter((group) => listed.has(group));
}

export function inScope(place: Placed, scope: Scope): boolean {
  if (scope.topic === undefined) return key(place.area) === key(scope.area);
  return key(place.area) === key(scope.area) && topicKey(place.topic) === topicKey(scope.topic);
}

export const sameScope = (a: Scope | undefined, b: Scope | undefined): boolean =>
  key(a?.area) === key(b?.area) && key(a?.topic) === key(b?.topic);

/** The area of this name, else the topic of it, as the voice says them. */
export function partNamed(all: Thing[], name: string): Scope | undefined {
  const { areas, topics } = overview(all);
  const wanted = topicKey(name);
  const groups = [...areas, ...areas.flatMap((area) => area.topics), ...topics];
  return groups.find((group) => topicKey(group.name) === wanted)?.scope;
}

/**
 * One line for each area and topic, in the order in which they first appeared, so that a new
 * arrival moves no line above it.
 */
export function overview(all: Thing[]): Overview {
  const place = placing(all);
  const areas = new Map<string, AreaGroup>();
  const topics = new Map<string, Group>();
  for (const thing of oldestFirst(all)) {
    const { area, topic } = place(thing);
    const count = thing.waiting ? 1 : 0;
    let parent: AreaGroup | undefined;
    if (area !== undefined) {
      parent = areas.get(topicKey(area));
      if (!parent) {
        parent = { scope: { area }, name: area, count: 0, topics: [] };
        areas.set(topicKey(area), parent);
      }
      parent.count += count;
    }
    const id = JSON.stringify([key(area) ?? null, topicKey(topic)]);
    let group = topics.get(id);
    if (!group) {
      const scope = { area: parent?.name, topic };
      group = { scope, name: scopeName(scope), count: 0 };
      topics.set(id, group);
      parent?.topics.push(group);
    }
    group.count += count;
  }
  return {
    areas: [...areas.values()],
    topics: [...topics.values()].filter(({ scope }) => scope.area === undefined),
  };
}
