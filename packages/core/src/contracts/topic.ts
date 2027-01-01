/**
 * A sender's short name for a subject. The rule is the `Topic` schema (one line, at most 200
 * characters) plus the spacing and comparison here, so that every part of OVH reads it alike.
 */
export function normalizeTopic(topic: string): string {
  return topic.trim().replace(/\s+/g, ' ');
}

/** Two topics name the same subject when their keys are equal: spacing and case do not count. */
export function topicKey(topic: string): string {
  return normalizeTopic(topic).toLowerCase();
}
