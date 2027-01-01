import { topicKey } from '../contracts';

/** Word similarity in the process. No model and no provider is asked. */
const stopWords = new Set(
  (
    'the and for with this that these those what which when where how should shall would could ' +
    'will can may are was were has have had does did not you your our their its from into about ' +
    'now der die das den dem des ein eine einen einem einer und oder mit für von vom zum zur bei ' +
    'auf aus nach über unter ist sind war soll sollen sollte kann können wird werden nicht ich wir ' +
    'sie ihr dein deine mein meine noch jetzt auch wie was wann'
  ).split(' '),
);

function words(text: string): Set<string> {
  return new Set(
    text
      .normalize('NFKC')
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 2 && !stopWords.has(word)),
  );
}

function pairs(text: string): Set<string> {
  const plain = topicKey(text);
  return new Set(
    Array.from({ length: Math.max(plain.length - 1, 1) }, (_, i) => plain.slice(i, i + 2)),
  );
}

/** Dice's coefficient: twice the shared parts over all parts. */
function overlap(left: Set<string>, right: Set<string>): number {
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const part of left) if (right.has(part)) shared += 1;
  return (2 * shared) / (left.size + right.size);
}

const enough = 0.5;

/** The closest of the candidates by their wording, best first. */
export function closest<T>(
  text: string,
  candidates: T[],
  wording: (item: T) => string,
  limit = 3,
): T[] {
  const own = words(text);
  return candidates
    .map((item) => ({ item, score: overlap(own, words(wording(item))) }))
    .filter(({ score }) => score >= enough)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ item }) => item);
}

/** Every topic once, the closest name first. */
export function orderedTopics(name: string, topics: string[], limit = 10): string[] {
  const unique = new Map(topics.map((topic) => [topicKey(topic), topic]));
  const own = pairs(name);
  return [...unique.values()]
    .map((topic) => ({ topic, score: overlap(own, pairs(topic)) }))
    .sort((a, b) => b.score - a.score || a.topic.localeCompare(b.topic))
    .slice(0, limit)
    .map(({ topic }) => topic);
}
