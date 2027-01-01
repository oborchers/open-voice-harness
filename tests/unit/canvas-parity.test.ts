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

/** Every variant of every built action, on the scene below. */
const variants: Partial<Record<CanvasCommand['action'], Omit<CanvasCommand, 'action'>[]>> = {
  list: [{}, { since: 0 }, { class: 'phone' }],
  open: [
    { ref: fresh },
    { ref: 'inbox' },
    { item: 4 },
    { item: 4, beside: 1 },
    { item: 4, class: 'phone' },
  ],
  close: [{ item: 1 }, { items: [1, 2] }],
  move: [
    { item: 1, x: 10, y: 5 },
    { item: 1, edge: 'right' },
    { item: 3, beside: 1 },
  ],
  resize: [
    { item: 1, w: 30, h: 20 },
    { item: 1, scale: 0.5 },
    { item: 1, fit: 40 },
  ],
  raise: [{ item: 1 }, { item: 1, over: 2 }],
  lower: [{ item: 2 }, { item: 2, under: 1 }],
  shelve: [{ item: 1 }, { items: [1, 2] }, { items: [1], others: true }],
};
/** Not built in the core yet. An action leaves this list with its variants above. */
const notBuilt: CanvasCommand['action'][] = [
  'tile',
  'swap',
  'fold',
  'unfold',
  'pin',
  'unpin',
  'group',
  'ungroup',
  'zoom',
  'enlarge',
  'restore',
  'focus',
  'overview',
  'tidy',
  'undo',
  'redo',
];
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
];

/** Items 1 to 3 on the canvas, item 4 in the inbox and one text that the canvas does not know. */
function scene() {
  const made = canvas();
  const caller = { principal: sender.principal, user: false };
  for (let opened = 0; opened < 3; opened++) made.open(caller, { sender: sender.name });
  made.store.workspace.canvas.receive(folder, { principal: 'planner' }, made.text());
  return { ...made, ref: made.text() };
}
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

/** What the user would find: every item with its place, and the log of what others did. */
const state = ({ store }: Scene) => [
  store.workspace.canvas.run(folder, watcher, { action: 'list' }),
  store.workspace.canvas.run(folder, watcher, { action: 'list', since: 0 }),
];

async function outcome(way: Way, command: CanvasCommand) {
  const at = scene();
  const given = command.ref === fresh ? { ...command, ref: at.ref } : command;
  const before = state(at);
  const result = await way(at, given).catch((error: Error) => ({ refused: error.message }));
  return { result, before, after: state(at) };
}

const cases = Object.entries(variants).flatMap(([action, inputs]) =>
  inputs.map((input) => ({ action, ...input }) as CanvasCommand),
);

test.each(cases.map((command) => [JSON.stringify(command), command] as const))(
  '%s does the same over the core, REST and MCP',
  async (_, command) => {
    const core = await outcome(ways.core, command);
    expect(core.result).not.toHaveProperty('refused');
    if (command.action !== 'list') expect(core.after).not.toEqual(core.before);
    expect(await outcome(ways.rest, command)).toEqual(core);
    expect(await outcome(ways.mcp, command)).toEqual(core);
  },
);

test('an action that is not built yet is refused alike by every way', async () => {
  expect(actions.filter((action) => !(action in variants))).toEqual(notBuilt);
  for (const action of notBuilt)
    for (const way of Object.values(ways)) {
      const { result, before, after } = await outcome(way, { action, item: 1 });
      expect(result).toEqual({ refused: `${action} is not available yet` });
      expect(after).toEqual(before);
    }
});

test.each([
  { action: 'move' },
  { action: 'close', item: 99 },
  { action: 'move', item: 1, class: 'phone' },
] as CanvasCommand[])('a refused command says the same everywhere: %o', async (command) => {
  const core = await outcome(ways.core, command);
  expect(core.result).toHaveProperty('refused');
  expect(await outcome(ways.rest, command)).toEqual(core);
  expect(await outcome(ways.mcp, command)).toEqual(core);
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
