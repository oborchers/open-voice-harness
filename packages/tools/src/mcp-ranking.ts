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
  /** What to do with them, as general verbs. */
  actions: string[];
}

function parse(query: string): Query {
  const terms = [...new Set(words(query))].filter((word) => !ignored.has(word));
  // The first general verb says what to do. One of another group is a thing, as in get the update.
  const group = verbs.get(terms.find((word) => verbs.has(word)) ?? '');
  const acts = (word: string) => group !== undefined && verbs.get(word) === group;
  return {
    things: [...new Set(terms.filter((word) => !acts(word)).map(singular))],
    actions: terms.filter(acts),
  };
}

/** The words of a tool name, without the server name that some servers put in front. */
function ownName(tool: Ranked, server: string[]): string[] {
  const all = words(tool.tool);
  const start = all.findIndex((word) => !server.includes(singular(word)));
  return start > 0 ? all.slice(start) : all;
}

function read<T extends Ranked>(tool: T, { things, actions }: Query) {
  const server = forms(tool.server);
  const name = ownName(tool, server);
  const nameForms = name.map(singular);
  const groups = new Set(actions.map((action) => verbs.get(action)!));
  const own = new Set(name.flatMap((word) => verbs.get(word) ?? []));
  // Whoever asks to read does not look for a tool that writes, so its name says less.
  const writes = [...groups].join() === String(reading) && own.size > 0 && !own.has(reading);
  const asked = name.filter(
    (word, index) =>
      groups.has(verbs.get(word) ?? -1) ||
      things.some((thing) => matches(thing, nameForms[index]!)),
  );
  const described = tool.fields.concat(tool.text).flatMap(forms);
  // A verb counts by the name. Elsewhere it is part of a sentence, unless the name has none.
  const action = [...groups].some((group) => own.has(group))
    ? 1
    : own.size === 0 && described.some((word) => groups.has(verbs.get(word) ?? -1))
      ? 0.25
      : 0;
  return {
    tool,
    action,
    // A short name that says just what was asked for is worth more than a long one.
    name: {
      tokens: nameForms,
      weight: writes ? 1 : 2 * (1 + asked.length / Math.max(name.length, 1)),
    },
    server: { tokens: server, weight: 2 },
    fields: { tokens: tool.fields.flatMap(forms), weight: 1.5 },
    // A name such as search or fetch says nothing about its things. The description does.
    text: { tokens: forms(tool.text), weight: name.every((word) => verbs.has(word)) ? 1.5 : 1 },
    score: 0,
  };
}
type Document<T extends Ranked> = ReturnType<typeof read<T>>;

/** Adds what each thing tells about each tool, and returns how rare the found things are. */
function scoreThings<T extends Ranked>(
  documents: Document<T>[],
  things: string[],
  nameOnly: ReadonlySet<string>,
): number[] {
  return things.flatMap((thing) => {
    const found = documents.flatMap((document) => {
      const { name, server, fields, text } = document;
      const zones = nameOnly.has(thing) ? [name] : [name, server, fields, text];
      const zone = zones.find(({ tokens }) => tokens.some((token) => matches(thing, token)));
      return zone ? [{ document, weight: zone.weight }] : [];
    });
    // A rare word tells more than one that most tools share.
    const rarity = Math.log(1 + (documents.length - found.length + 0.5) / (found.length + 0.5));
    for (const { document, weight } of found) document.score += weight * rarity;
    return found.length ? [rarity] : [];
  });
}

/**
 * The words of the only server among the tools. They tell no tool from another, so they count only
 * where a name holds them, such as calendar in list_calendars.
 */
function chosenServer(tools: readonly Ranked[], { things, actions }: Query): Set<string> {
  const servers = new Set(tools.map(({ server }) => server));
  const alone = things.length + actions.length === 1;
  return new Set(servers.size === 1 && !alone ? forms([...servers][0]!) : []);
}

/** Best first, without the tools that share no word with the query. Ties keep their order. */
export function rankTools<T extends Ranked>(tools: readonly T[], query: string): T[] {
  const asked = parse(query);
  const documents = tools.map((tool) => read(tool, asked));
  const rarities = scoreThings(documents, asked.things, chosenServer(tools, asked));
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
