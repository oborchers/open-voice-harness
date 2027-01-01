import { topicKey, type Decision } from '@ovh/core/contracts';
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

export interface AreaGroup extends Group {
  topics: Group[];
}

export interface Overview {
  areas: AreaGroup[];
  /** Topics that no area holds. */
  topics: Group[];
}

export const scopeName = ({ area, topic }: Scope): string =>
  topic === undefined ? area! : topic || 'Other';

const key = (name: string | undefined) => (name === undefined ? undefined : topicKey(name));

/** Where a decision belongs. Without an area it takes the one that its topic was last used with. */
export function placing(decisions: Decision[]) {
  const areas = new Map<string, string>();
  for (const { content } of [...decisions].sort((a, b) => a.created_at.localeCompare(b.created_at)))
    if (content.area && content.topic) areas.set(topicKey(content.topic), content.area);
  return ({ content: { area, topic = '' } }: Decision): Placed => ({
    area: area ?? (topic ? areas.get(topicKey(topic)) : undefined),
    topic,
  });
}

export type Place = ReturnType<typeof placing>;

export function inScope(place: Placed, scope: Scope): boolean {
  if (scope.topic === undefined) return key(place.area) === key(scope.area);
  return key(place.area) === key(scope.area) && topicKey(place.topic) === topicKey(scope.topic);
}

export const sameScope = (a: Scope | undefined, b: Scope | undefined): boolean =>
  key(a?.area) === key(b?.area) && key(a?.topic) === key(b?.topic);

/**
 * One line for each area and topic, in the order in which they first appeared, so that a new
 * arrival moves no line above it.
 */
export function overview(decisions: Decision[], now: number): Overview {
  const place = placing(decisions);
  const areas = new Map<string, AreaGroup>();
  const topics = new Map<string, Group>();
  const oldest = [...decisions].sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const decision of oldest) {
    const { area, topic } = place(decision);
    const count = needsAnswer(decision, now) ? 1 : 0;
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
