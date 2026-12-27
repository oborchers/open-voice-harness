/**
 * The step diagram of a text: a fenced block of the language below that holds JSON. Server and
 * browser read it here, so both accept the same blocks.
 */
export const stepsLanguage = 'ovh-steps';

export interface StepFlow {
  /** The arrow without its name, such as `user>server`. */
  key: string;
  from: string;
  to: string;
  label?: string;
}

export interface Step {
  title: string;
  text?: string;
  flows: StepFlow[];
  /** Nodes to bring forward without an arrow. */
  focus: string[];
  /** Nodes that drop out from here on, until a flow or a focus names them again. */
  off: string[];
}

export interface Steps {
  /** In the order they are read. */
  nodes: { id: string; name: string }[];
  steps: Step[];
}

class Invalid extends Error {}

function check(holds: unknown, problem: string): asserts holds {
  if (!holds) throw new Invalid(problem);
}

function object(value: unknown, where: string, fields: string[]): Record<string, unknown> {
  check(value && typeof value === 'object' && !Array.isArray(value), `${where} is not an object`);
  const unknown = Object.keys(value).find((key) => !fields.includes(key));
  check(!unknown, `${where} has no field "${unknown}"`);
  return value as Record<string, unknown>;
}

function words(value: unknown, where: string, longest: number): string {
  check(typeof value === 'string' && value.trim(), `${where} is missing`);
  check(Array.from(value).length <= longest, `${where} is longer than ${longest} characters`);
  return value.trim();
}

function list(value: unknown, where: string, most: number): unknown[] {
  if (value === undefined) return [];
  check(Array.isArray(value), `${where} is not a list`);
  check(value.length <= most, `${where} has more than ${most} entries`);
  return value;
}

function readNodes(value: unknown): Steps['nodes'] {
  check(value && typeof value === 'object' && !Array.isArray(value), '"nodes" is not an object');
  const entries = Object.entries(value);
  check(entries.length >= 2 && entries.length <= 8, '"nodes" needs 2 to 8 entries');
  return entries.map(([id, name]) => {
    // A number would leave its place in the object, so an ID starts with a letter.
    check(/^[a-z][a-z0-9_-]{0,39}$/.test(id), `node ID "${id}" is not a-z, 0-9, _ or -`);
    return { id, name: words(name, `the name of node "${id}"`, 40) };
  });
}

function known(id: unknown, ids: Set<string>, where: string): string {
  check(typeof id === 'string' && ids.has(id), `${where} names no node "${String(id)}"`);
  return id;
}

function readFlow(value: unknown, ids: Set<string>, where: string): StepFlow {
  check(typeof value === 'string', `${where}: a flow is not a text`);
  const parts = /^([^>:]*)>([^>:]*)(?::(.*))?$/s.exec(value);
  check(parts, `${where}: flow "${value}" is not "from>to" or "from>to: name"`);
  const named = `${where}: flow "${value}"`;
  const from = known(parts[1]!.trim(), ids, named);
  const to = known(parts[2]!.trim(), ids, named);
  check(from !== to, `${named} goes from a node to itself`);
  const label = parts[3]?.trim();
  return {
    key: `${from}>${to}`,
    from,
    to,
    ...(label && { label: words(label, `${where}: the name of a flow`, 40) }),
  };
}

function readStep(value: unknown, ids: Set<string>, where: string): Step {
  const step = object(value, where, ['title', 'text', 'flows', 'focus', 'off']);
  const named = (field: 'focus' | 'off') =>
    list(step[field], `${where}: "${field}"`, ids.size).map((id) =>
      known(id, ids, `${where}: "${field}"`),
    );
  const flows = list(step['flows'], `${where}: "flows"`, 4).map((flow) =>
    readFlow(flow, ids, where),
  );
  // One arrow is drawn for each pair of nodes and direction.
  const twice = flows.find(({ key }, at) => flows.findIndex((flow) => flow.key === key) !== at);
  check(!twice, `${where}: two flows go "${twice?.key}"; give them one name`);
  return {
    title: words(step['title'], `${where}: the title`, 80),
    ...(step['text'] !== undefined && { text: words(step['text'], `${where}: the text`, 300) }),
    flows,
    focus: named('focus'),
    off: named('off'),
  };
}

function json(source: string): unknown {
  try {
    return JSON.parse(source);
  } catch (error) {
    throw new Invalid(`the block is not valid JSON: ${(error as Error).message}`);
  }
}

/** The diagram of a block, or in words the first thing that is wrong with it. */
export function parseSteps(source: string): Steps | { problem: string } {
  try {
    const block = object(json(source), 'the block', ['nodes', 'steps']);
    const nodes = readNodes(block['nodes']);
    const ids = new Set(nodes.map(({ id }) => id));
    const steps = list(block['steps'], '"steps"', 12);
    check(steps.length, '"steps" needs at least one step');
    return { nodes, steps: steps.map((step, at) => readStep(step, ids, `Step ${at + 1}`)) };
  } catch (error) {
    if (!(error instanceof Invalid)) throw error;
    const problem = error.message;
    return { problem: problem.charAt(0).toUpperCase() + problem.slice(1) };
  }
}

/** As much of a Markdown syntax tree as finding the block needs. */
export interface MarkdownTree {
  type: string;
  lang?: string | null | undefined;
  value?: string;
  children?: MarkdownTree[];
  position?:
    { start: { offset?: number | undefined }; end: { offset?: number | undefined } } | undefined;
}

/** A text draws one diagram, its first. Any further one stays code. */
export function firstStepsBlock(node: MarkdownTree): MarkdownTree | undefined {
  if (node.type === 'code' && node.lang === stepsLanguage) return node;
  for (const child of node.children ?? []) {
    const found = firstStepsBlock(child);
    if (found) return found;
  }
  return undefined;
}
