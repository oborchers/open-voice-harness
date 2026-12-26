/**
 * Ranks tools for a search by the words of their name, server, fields and description. The rarity of
 * a word comes from BM25. The rest of BM25 is left out: it reads a long description as a weak match
 * and a repeated word as a strong one, while tool descriptions differ much in length.
 */
export interface Ranked {
  name: string;
  server: string;
  tool: string;
  fields: string[];
  text: string;
}

const ignored = new Set(
  'a all an and are do for from how i in is it me my of on or the this that to what where with'.split(
    ' ',
  ),
);

/** A general verb says less than the thing it acts on. Those of one line mean the same. */
const reading = 0;
const verbs = new Map(
  [
    'get list search find show fetch read query lookup retrieve check describe browse',
    'create add make insert',
    'update edit change modify set',
    'delete remove discard trash',
  ].flatMap((line, group) => line.split(' ').map((verb) => [verb, group] as const)),
);

/** One form for a word and its plural. Both sides of a match pass through it. */
function singular(word: string): string {
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (/(?:ss|us|x|ch|sh)es$/.test(word)) return word.slice(0, -2);
  return word.length > 3 && /[^su]s$/.test(word) ? word.slice(0, -1) : word;
}

function words(text: string): string[] {
  const split = text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  return split.match(/[\p{L}\p{N}]+/gu) ?? [];
}

const forms = (text: string) => words(text).map(singular);

/** A word also finds its longer forms, such as ship in shipment. */
function matches(word: string, token: string): boolean {
  if (word.length >= 3 && token.startsWith(word)) return true;
  return token === word || (token.length >= 4 && word.startsWith(token));
}

interface Query {
  /** The things that are asked for. */
  things: string[];
  /** The group of the general verb that says what to do with them. */
  action: number | undefined;
}

/**
 * The written name of the only server among the tools tells no tool from another, so it is left out
 * when the words ask for something else. Another form, such as calendars, asks for that thing.
 */
function withoutServer(tools: readonly Ranked[], terms: string[]): string[] {
  const servers = new Set(tools.map(({ server }) => server));
  const label = servers.size === 1 ? words([...servers][0]!) : [];
  if (!label.every((word) => terms.includes(word))) return terms;
  const rest = terms.filter((word) => !label.includes(word));
  return rest.some((word) => !verbs.has(word)) ? rest : terms;
}

function parse(tools: readonly Ranked[], query: string): Query {
  const written = [...new Set(words(query))].filter((word) => !ignored.has(word));
  const terms = withoutServer(tools, written);
  // The first general verb says what to do. A later one is a thing, as in get the contact list.
  const action = terms.find((word) => verbs.has(word));
  return {
    things: [...new Set(terms.filter((word) => word !== action).map(singular))],
    action: verbs.get(action ?? ''),
  };
}

/** The words of a tool name, without the server name that some servers put in front. */
function ownName(tool: Ranked, server: string[]): string[] {
  const all = words(tool.tool);
  const start = all.findIndex((word) => !server.includes(singular(word)));
  return start > 0 ? all.slice(start) : all;
}

/** A name starts with what the tool does, so a verb that is asked for as a thing comes later. */
const past = (thing: string, tokens: string[]) => (verbs.has(thing) ? tokens.slice(1) : tokens);

function read<T extends Ranked>(tool: T, { things, action }: Query) {
  const server = forms(tool.server);
  const name = ownName(tool, server);
  const tokens = name.map(singular);
  const own = new Set(name.flatMap((word) => verbs.get(word) ?? []));
  const acts = action !== undefined && own.has(action);
  // Whoever asks to read does not look for a tool that writes, so its name says less.
  const writes = action === reading && own.size > 0 && !acts;
  const asked = new Set(
    things.flatMap((thing) => past(thing, tokens).filter((token) => matches(thing, token))),
  );
  const named = name.filter(
    (word, index) =>
      (verbs.get(word) === action && action !== undefined) || asked.has(tokens[index]!),
  );
  const described = tool.fields.concat(tool.text).flatMap(forms);
  // A verb counts by the name. Elsewhere it is part of a sentence, unless the name has none.
  const elsewhere = own.size === 0 && described.some((word) => verbs.get(word) === action);
  return {
    tool,
    action: acts ? 1 : action !== undefined && elsewhere ? 0.25 : 0,
    // A short name that says just what was asked for is worth more than a long one.
    name: { tokens, weight: writes ? 1 : 2 * (1 + named.length / Math.max(name.length, 1)) },
    server: { tokens: server, weight: 2 },
    fields: { tokens: tool.fields.flatMap(forms), weight: 1.5 },
    // A name such as search or fetch says nothing about its things. The description does.
    text: { tokens: forms(tool.text), weight: name.every((word) => verbs.has(word)) ? 1.5 : 1 },
    score: 0,
  };
}
type Document<T extends Ranked> = ReturnType<typeof read<T>>;

/** Adds what each thing tells about each tool, and returns how rare the found things are. */
function scoreThings<T extends Ranked>(documents: Document<T>[], things: string[]): number[] {
  return things.flatMap((thing) => {
    const found = documents.flatMap((document) => {
      const { name, server, fields, text } = document;
      const zones = [{ ...name, tokens: past(thing, name.tokens) }, server, fields, text];
      const zone = zones.find(({ tokens }) => tokens.some((token) => matches(thing, token)));
      return zone ? [{ document, weight: zone.weight }] : [];
    });
    // A rare word tells more than one that most tools share.
    const rarity = Math.log(1 + (documents.length - found.length + 0.5) / (found.length + 0.5));
    for (const { document, weight } of found) document.score += weight * rarity;
    return found.length ? [rarity] : [];
  });
}

/** Best first, without the tools that share no word with the query. Ties keep their order. */
export function rankTools<T extends Ranked>(tools: readonly T[], query: string): T[] {
  const asked = parse(tools, query);
  const documents = tools.map((tool) => read(tool, asked));
  const rarities = scoreThings(documents, asked.things);
  // A verb weighs as much as a thing in a description, so less than one in a name.
  const verbWeight = rarities.length
    ? rarities.reduce((sum, rarity) => sum + rarity, 0) / rarities.length
    : 1;
  for (const document of documents) {
    document.score += verbWeight * document.action;
    const { name, tool } = document.tool;
    // A name that was copied into the query is what the model means.
    if ([name, tool].includes(query.trim())) document.score += 1000;
  }
  return documents
    .filter(({ score }) => score > 0)
    .sort((left, right) => right.score - left.score)
    .map(({ tool }) => tool);
}
