/** Ranks tools for a search by the words of their name, server, fields and description. */
export interface Ranked {
  name: string;
  server: string;
  tool: string;
  fields: string[];
  text: string;
}

const ignored = new Set(
  'a an and are do for from how i in is it me my of on or the this that to what where with'.split(
    ' ',
  ),
);

function words(text: string): string[] {
  const split = text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return split.match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** A word also finds its longer forms, such as ship in shipment or shipments. */
function matches(word: string, token: string): boolean {
  if (word.length >= 3 && token.startsWith(word)) return true;
  return token === word || (token.length >= 4 && word.startsWith(token));
}

/** Best first, without the tools that share no word with the query. Ties keep their order. */
export function rankTools<T extends Ranked>(tools: readonly T[], query: string): T[] {
  const terms = [...new Set(words(query))].filter((word) => !ignored.has(word));
  const documents = tools.map((tool) => ({
    tool,
    zones: [
      { tokens: words(tool.tool), weight: 4 },
      { tokens: words(tool.server), weight: 2 },
      { tokens: tool.fields.flatMap(words), weight: 1.5 },
      { tokens: words(tool.text), weight: 1 },
    ],
    // A name that was copied into the query is what the model means.
    score: [tool.name, tool.tool].includes(query.trim()) ? 1000 : 0,
  }));
  for (const term of terms) {
    const found = documents.flatMap((document) => {
      const zone = document.zones.find(({ tokens }) => tokens.some((t) => matches(term, t)));
      return zone ? [{ document, weight: zone.weight }] : [];
    });
    // A rare word tells more than one that most tools share.
    const rarity = Math.log(1 + (documents.length - found.length + 0.5) / (found.length + 0.5));
    for (const { document, weight } of found) document.score += weight * rarity;
  }
  return documents
    .filter(({ score }) => score > 0)
    .sort((left, right) => right.score - left.score)
    .map(({ tool }) => tool);
}
