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

/** The topic and area of a thing. */
export interface Filed {
  topic?: string | undefined;
  area?: string | undefined;
}

/** Whether a sender is to be told: what it says differs from where the thing is filed. */
export const refiled = (sent: Filed, filed: Filed): boolean =>
  topicKey(sent.topic ?? '') !== topicKey(filed.topic ?? '') ||
  topicKey(sent.area ?? '') !== topicKey(filed.area ?? '');

/** The sentence that tells a sender about a correction. */
export function correction({ topic, area }: Filed): string {
  const where = [topic && `topic “${topic}”`, area && `area “${area}”`].filter(Boolean);
  return `This was filed anew: ${where.join(', ')}. It stays there; use these names from now on.`;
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
