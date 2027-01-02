/** Every canvas command gives the same result and state over the core, REST and MCP. */
import { existsSync } from 'node:fs';
import { expect, test } from 'bun:test';
import type { CanvasCommand } from '@ovh/core/contracts';
import { canvasApi, canvasDesk } from '../../packages/server/src/ingress/canvas-api';
import { canvasTools } from '../../packages/server/src/ingress/generated/canvas-tools';
import { callCanvasTool } from '../../packages/server/src/ingress/mcp-canvas';
import openapi from '../../schemas/openapi.json';
import schema from '../../schemas/runtime.json';
import { canvas } from './canvas-helper';

const folder = '/project';
const sender = { principal: 'local', name: 'local' } as const;
const watcher = { principal: 'user', user: true };
const actions = schema.$defs.CanvasCommand.properties.action.enum as CanvasCommand['action'][];
const fresh = 'the new text';
const asks = 'the question';

interface Variant {
  command: object;
  /** Commands that the scene needs before, run as the caller of the variant unless as the user. */
  given?: CanvasCommand[];
  asUser?: true;
}
const plain = (command: object): Variant => ({ command });
const after = (command: object, ...given: CanvasCommand[]): Variant => ({
  command,
  given,
});
/** A command on the workbench, where items 1 and 2 already lie. */
const onBench = (command: object, ...given: CanvasCommand[]): Variant => ({
  command: { ...command, class: 'bench' },
  given: [
    { action: 'open', item: 1, class: 'bench' },
    { action: 'open', item: 2, class: 'bench' },
    ...given,
  ],
});
/** A command on a part of the question that the scene asks, which lies there too. */
const asked = (command: object): Variant =>
  onBench(command, { action: 'open', ref: asks, class: 'bench' });
const shifted: CanvasCommand = { action: 'move', item: 1, x: 100, y: 50, class: 'bench' };
const plan: CanvasCommand = { action: 'group', items: [1, 2], name: 'plan' };
const moved: CanvasCommand = { action: 'move', item: 1, x: 10, y: 5 };
const filed: CanvasCommand = { action: 'assign', item: 1, topic: 'Kitchen' };
/** Stands for the order that the scene gave, whose ID is new in each. */
const theOrder = 'the order';
const handedOn: CanvasCommand = { action: 'send', item: 1, to: 'planner', text: 'Fix it' };

/** Every variant of every action, on the scene below. */
const variants: Record<CanvasCommand['action'], Variant[]> = {
  list: [
    ...[{}, { since: 0 }, { class: 'phone' as const }].map(plain),
    onBench({}),
    onBench({ since: 0 }),
  ],
  open: [
    ...[
      { ref: fresh },
      { ref: 'inbox' },
      { item: 4 },
      { item: 4, beside: 1 },
      { item: 4, class: 'phone' as const },
      { item: 4, class: 'bench' as const },
      { ref: fresh, class: 'bench' as const, x: 100, y: 200 },
    ].map(plain),
    onBench({ item: 3, beside: 1 }),
    after({ set: 'plan' }, plan, { action: 'shelve', set: 'plan' }),
  ],
  close: [
    ...[{ item: 1 }, { items: [1, 2] }].map(plain),
    after({ set: 'plan' }, plan),
    onBench({ item: 1 }),
  ],
  move: [
    ...[
      { item: 1, x: 10, y: 5 },
      { item: 1, edge: 'right' as const },
      { item: 3, beside: 2 },
    ].map(plain),
    after({ set: 'plan', x: 20, y: 10 }, plan),
    onBench({ item: 1, x: 100, y: 50 }),
    onBench({ item: 1, beside: 2 }),
    asked({ item: 5, part: 'context', x: 300, y: 300 }),
    asked({ item: 5, part: 'context', beside: 1 }),
  ],
  resize: [
    ...[
      { item: 1, w: 30, h: 20 },
      { item: 1, scale: 0.5 },
      { item: 1, fit: 40 },
    ].map(plain),
    onBench({ item: 1, w: 2000, h: 1500 }),
  ],
  tile: [
    ...[
      { item: 1, zone: 'right' as const },
      { item: 1, zone: 'center' as const },
    ].map(plain),
    after({ item: 1, restore: true }, { action: 'tile', item: 1, zone: 'left' }),
    onBench({ item: 1, zone: 'left' }),
  ],
  swap: [{ items: [1, 2] }].map(plain),
  raise: [...[{ item: 1 }, { item: 1, over: 2 }].map(plain), onBench({ item: 1 })],
  lower: [...[{ item: 2 }, { item: 2, under: 1 }].map(plain), onBench({ item: 2 })],
  fold: [...[{ items: [1] }].map(plain), after({ set: 'plan' }, plan)],
  unfold: [after({ items: [1] }, { action: 'fold', items: [1] })],
  pin: [{ items: [1, 2] }].map(plain),
  unpin: [after({ items: [1] }, { action: 'pin', items: [1] })],
  group: [{ items: [1, 2], name: 'plan' }].map(plain),
  ungroup: [after({ name: 'plan' }, plan), after({ items: [1] }, plan)],
  shelve: [
    ...[{ item: 1 }, { items: [1, 2] }, { items: [1], others: true as const }].map(plain),
    after({ set: 'plan' }, plan),
  ],
  zoom: [
    { item: 1, percent: 150 },
    { item: 1, step: 1 as const },
    { item: 1, by_percent: 20 },
  ]
    .map(plain)
    .concat(onBench({ item: 1, percent: 150 })),
  enlarge: [{ item: 1 }, { item: 1, screen: 'call' }].map(plain),
  restore: [{}, { item: 1 }].map(plain),
  focus: [{ item: 1 }, {}].map(plain),
  overview: [{}, { show: false }].map(plain),
  tidy: [
    after({}, moved),
    after({ sizes: 'default' as const }, moved),
    after({ item: 1 }, moved),
    onBench({}, shifted),
  ],
  assign: [
    plain({ item: 1, topic: 'Kitchen' }),
    plain({ item: 4, topic: 'Kitchen', area: 'House' }),
    after({ from: 'Kitchen', topic: 'Bathroom' }, filed),
    after({ from: 'Kitchen', area: 'House' }, filed),
    onBench({ item: 1, topic: 'Kitchen' }),
  ],
  send: [
    ...[
      { items: [1, 2], to: 'planner', text: 'Fix the heading' },
      { item: 3, to: 'website-main', text: 'Look at it' },
    ].map(plain),
  ],
  withdraw: [after({ order: theOrder }, handedOn)],
  undo: [
    after({}, moved),
    after({ by: 'local' }, moved),
    { command: { since: 0 }, given: [moved], asUser: true },
    onBench({}, shifted),
  ],
  redo: [
    after({}, moved, { action: 'undo' }),
    onBench({}, shifted, { action: 'undo', class: 'bench' }),
  ],
};
/** Actions that the hand and the voice cannot reach yet. This list only gets shorter. */
const unreached = [
  'list',
  'open',
  'close',
  'move',
  'resize',
  'tile',
  'swap',
  'raise',
  'lower',
  'fold',
  'unfold',
  'pin',
  'unpin',
  'group',
  'ungroup',
  'shelve',
  'zoom',
  'enlarge',
  'restore',
  'focus',
  'overview',
  'tidy',
  'undo',
  'redo',
  'send',
  'withdraw',
  'assign',
];

/** Items 1 to 3 on the canvas, item 4 in the inbox and one text that the canvas does not know. */
function scene() {
  const made = canvas();
  const caller = { principal: sender.principal, user: false };
  for (let opened = 0; opened < 3; opened++) made.open(caller, { sender: sender.name });
  made.store.workspace.canvas.receive(folder, { principal: 'planner' }, made.text());
  const asker = { principal: 'planner', name: 'planner' };
  made.store.workspace.decisions.put(folder, question, asker);
  return { ...made, ref: made.text() };
}
const question = {
  key: 'tiles',
  form: 'action',
  question: 'Order the tiles?',
  context: 'Delivery takes two weeks. '.repeat(12),
} as const;
const decided = ({ store }: Scene) => store.workspace.decisions.list(folder);
type Scene = ReturnType<typeof scene>;
type Way = (at: Scene, command: CanvasCommand) => Promise<unknown>;

const ways: Record<'core' | 'rest' | 'mcp', Way> = {
  core: ({ store }, command) =>
    new Promise((resolve) => {
      const caller = { principal: sender.principal, user: false };
      resolve(store.workspace.canvas.run(folder, caller, { sender: sender.name, ...command }));
    }),
  async rest({ store }, command) {
    const request = new Request('http://ovh.test/v1/canvas/commands', {
      method: 'POST',
      body: JSON.stringify(command),
    });
    const identity = { kind: 'local', sender: sender.principal } as const;
    const response = await canvasApi(canvasDesk(store, folder))(request, identity, () => true);
    return (await response!.json()) as unknown;
  },
  mcp: ({ store }, command) =>
    new Promise((resolve, reject) => {
      const params = { name: 'canvas', arguments: command };
      const context = { author: sender, key: '' };
      const reply = callCanvasTool(canvasDesk(store, folder), params, context);
      const { structuredContent, isError } = reply as {
        structuredContent: { error?: string };
        isError: boolean;
      };
      if (isError) reject(new Error(structuredContent.error));
      else resolve(structuredContent);
    }),
};

const sentOrder = ({ store }: Scene) =>
  store.workspace.canvas
    .run(folder, watcher, { action: 'list' })
    .items.flatMap(({ sent }) => sent?.order ?? [])[0]!;

/** What the user would find: every item with its place, and the log of what others did. */
const state = ({ store }: Scene) => [
  store.workspace.canvas.run(folder, watcher, { action: 'list' }),
  store.workspace.canvas.run(folder, watcher, { action: 'list', since: 0 }),
];

/** One command over one way on a fresh scene: its answer, the state and what screens are told. */
async function outcome(way: Way, command: CanvasCommand, variant?: Variant) {
  const at = scene();
  for (const step of variant?.given ?? [])
    at.store.workspace.canvas.run(
      folder,
      { principal: sender.principal, user: false },
      {
        sender: sender.name,
        ...step,
        ...(step.ref === asks && { ref: decided(at).decisions[0]!.id }),
      },
    );
  // Undo since a point takes back what others did, so the one who undoes is someone else.
  const given = {
    ...command,
    ...(command.order === theOrder && { order: sentOrder(at) }),
    ...(command.ref === fresh && { ref: at.ref }),
    ...(variant?.asUser && { sender: 'someone' }),
  };
  const before = state(at);
  const decisions = decided(at);
  const told: unknown[] = [];
  at.store.workspace.subscribe(({ type, refs, data }) => told.push({ type, refs, data }));
  const result = await way(at, given).catch((error: Error) => ({ refused: error.message }));
  // No command of the canvas answers, closes or changes a decision.
  expect(decided(at)).toEqual(decisions);
  return { result, before, after: state(at), told };
}

const cases = Object.entries(variants).flatMap(([action, list]) =>
  list.map((variant) => {
    const command = { action, ...variant.command } as CanvasCommand;
    return [JSON.stringify(command), command, variant] as const;
  }),
);

test.each(cases)('%s does the same over the core, REST and MCP', async (_, command, variant) => {
  const core = await outcome(ways.core, command, variant);
  expect(core.result).not.toHaveProperty('refused');
  // A command arranges or tells the screens something. Only list does neither.
  if (command.action !== 'list') expect([core.after, core.told]).not.toEqual([core.before, []]);
  expect(await outcome(ways.rest, command, variant)).toEqual(core);
  expect(await outcome(ways.mcp, command, variant)).toEqual(core);
});

test('every action of the schema has its variants here', () => {
  expect(Object.keys(variants).sort()).toEqual([...actions].sort());
});

test.each([
  { action: 'move' },
  { action: 'close', item: 99 },
  { action: 'move', item: 1, class: 'phone' },
  { action: 'redo' },
] as CanvasCommand[])('a refused command says the same everywhere: %o', async (command) => {
  const core = await outcome(ways.core, command);
  expect(core.result).toHaveProperty('refused');
  expect(core.after).toEqual(core.before);
  expect(await outcome(ways.rest, command)).toEqual(core);
  expect(await outcome(ways.mcp, command)).toEqual(core);
});

test('a request_id of another command is refused alike by every way', async () => {
  for (const way of Object.values(ways)) {
    const at = scene();
    await way(at, { action: 'close', item: 1, request_id: 'once' });
    const before = state(at);
    const again = way(at, { action: 'close', item: 2, request_id: 'once' });
    const refused = await again.catch((error: Error) => error.message);
    expect(refused).toBe('Idempotency key reused for a different request');
    expect(state(at)).toEqual(before);
  }
});

test('a fault that is no refusal stays a fault over MCP', () => {
  const broken = {
    folder,
    canvas: {
      run: () => {
        throw new Error('disk full');
      },
    } as unknown as ReturnType<typeof canvasDesk>['canvas'],
  };
  const params = { name: 'canvas', arguments: { action: 'list' } };
  expect(() => callCanvasTool(broken, params, { author: sender, key: '' })).toThrow('disk full');
});

test('REST and MCP take the command schema that the core takes', () => {
  const [tool] = canvasTools;
  const { properties } = schema.$defs.CanvasCommand;
  const taken: Record<string, unknown> = tool!.inputSchema.properties;
  expect(Object.keys(taken)).toEqual(Object.keys(properties));
  expect(taken['action']).toMatchObject({ enum: actions });
  const post = openapi.paths['/v1/canvas/commands'].post;
  expect(post.requestBody.content['application/json'].schema).toEqual({
    $ref: '#/components/schemas/CanvasCommand',
  });
});

test('the lists of missing ways name what really is missing', () => {
  // The hand gets its list of gestures with the windows, the voice its tool with its own part.
  expect(existsSync('apps/web/ui/canvas/gestures.ts')).toBe(false);
  expect(Object.keys(schema['x-agent-tools'])).not.toContain('canvas');
  expect(Object.keys(schema['x-builtins'])).not.toContain('canvas');
  expect(actions as string[]).toEqual(unreached);
});
