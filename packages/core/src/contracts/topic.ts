/**
 * A sender's short name for a subject. The rule is the `Topic` schema (one line, at most 80
 * characters) plus the spacing and comparison here, so that every part of OVH reads it alike.
 */
export function normalizeTopic(topic: string): string {
  return topic.trim().replace(/\s+/g, ' ');
}

/** Two topics name the same subject when their keys are equal: spacing and case do not count. */
export function topicKey(topic: string): string {
  return normalizeTopic(topic).toLowerCase();
}

interface Named {
  topic?: string | null | undefined;
  area?: string | null | undefined;
}

/**
 * The topics of things by their key, in the order of their first use, each with the area that it
 * was last used with. The things come oldest first.
 */
export function topicsInUse(
  things: Iterable<Named>,
): Map<string, { topic: string; area?: string }> {
  const topics = new Map<string, { topic: string; area?: string }>();
  for (const { topic, area } of things) {
    if (!topic) continue;
    const key = topicKey(topic);
    const known = topics.get(key) ?? { topic };
    topics.set(key, area ? { ...known, area } : known);
  }
  return topics;
}
