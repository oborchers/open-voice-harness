/** The rules behind the direct offer of connected tools. */
import { expect, test } from 'bun:test';
import { effectiveConfig, profileText } from '@ovh/core';
import type { JsonValue, LiveAdapter, LiveTool } from '@ovh/core/contracts';
import { McpTools, definition } from '@ovh/tools';
import { builtinHarness, completed } from '../builtin-helper';
import { strictFunction } from '../../packages/live/src/openai-strict';
import { clientToolAllowed } from '../../packages/server/src/bootstrap/client-policy';
import { planWithConnected } from '../../packages/server/src/bootstrap/live-instructions';
import { callPolicy } from '../../packages/server/src/bootstrap/call/runtime';
import { withoutSpareCall } from '../../packages/server/src/bootstrap/mcp-search-note';
import { mcpCatalogs } from '../../packages/server/src/bootstrap/mcp-loading';
import { mcpVoiceTools } from '../../packages/server/src/bootstrap/mcp-voice-tools';
import { replaceableLive } from '../../packages/server/src/bootstrap/replaceable-live';
import { declarableSchema } from '../../packages/tools/src/mcp-schema';
import { selectDeclarations } from '../../packages/tools/src/mcp-selection';
import { RelayLive } from '../fixtures/relay-live';
import { resolvedLive } from '../live/configured-adapter';

const object = (
  properties: Record<string, JsonValue>,
  rest: Record<string, JsonValue> = {},
): JsonValue => ({ type: 'object', properties, ...rest });

test('a connected schema is declared without the keywords a provider may refuse', () => {
  const schema = object(
    {
      id: { type: 'string', format: 'uuid', pattern: '^[a-f0-9-]+$', description: 'Record ID.' },
      when: { type: 'string', format: 'date-time' },
      kind: { const: 'note' },
      count: { type: 'integer', exclusiveMinimum: 0, default: 5 },
      free: { type: 'object' },
      either: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    },
    { $schema: 'https://json-schema.org/draft/2020-12/schema', $defs: {} },
  );
  expect(declarableSchema(schema as never)).toEqual(
    object({
      id: { type: 'string', description: 'Record ID.' },
      when: { type: 'string', format: 'date-time' },
      kind: { enum: ['note'] },
      count: { type: 'integer', default: 5 },
      free: { type: 'object', additionalProperties: true },
      either: { anyOf: [{ type: 'string' }, { type: 'null' }] },
    }) as never,
  );
  expect(declarableSchema({ type: 'object' })).toEqual(object({}) as never);
});

test.each([
  ['a reference', object({ a: { $ref: '#/$defs/a' } })],
  ['oneOf', object({ a: { oneOf: [{ type: 'string' }] } })],
  ['allOf', object({ a: { allOf: [{ type: 'string' }] } })],
  ['an array without items', object({ a: { type: 'array' } })],
  ['a tuple', object({ a: { type: 'array', items: [{ type: 'string' }] } })],
  ['a combination at the root', object({}, { anyOf: [{ required: ['a'] }] })],
  ['a root that is no object', { type: 'string' }],
  ['a type that does not exist', object({ a: { type: 'strng' } })],
  ['required that is no list', object({ a: { type: 'object', required: 'b' } })],
  ['an empty choice', object({ a: { enum: [] } })],
  ['no alternative', object({ a: { anyOf: [] } })],
  ['no type', object({ a: { type: [] } })],
  ['a negative length', object({ a: { type: 'string', minLength: -1 } })],
])('%s keeps a connected tool on mcp_call', (_, schema) => {
  expect(declarableSchema(schema as never)).toBeUndefined();
});

test('GPT-Live keeps optional fields and open objects out of strict mode', () => {
  expect(strictFunction(object({ a: { type: 'string' } }, { required: [] })).strict).toBe(false);
  const open = object(
    { map: { type: 'object', additionalProperties: true } },
    { required: ['map'], additionalProperties: false },
  );
  expect(strictFunction(open).strict).toBe(false);
});

const catalog = (server: string, count: number, bytes = 100, complete = true) => ({
  complete,
  tools: Array.from({ length: count }, (_, index) => ({ name: `${server}__${index}`, bytes })),
});

test('looked-up tools come first, then whole catalogs in configured order', () => {
  const chosen = (found: string[], room = 100) => [
    ...selectDeclarations(found, [catalog('a', 2, 10_000), catalog('b', 3, 5000)], room),
  ];
  // Both fit together only without the second.
  expect(chosen([])).toEqual(['a__0', 'a__1']);
  expect(chosen(['b__2', 'b__0'])).toEqual(['b__2', 'b__0', 'a__0', 'a__1']);
  expect(chosen([], 1)).toEqual([]);
  expect([...selectDeclarations([], [catalog('a', 19)], 100)]).toHaveLength(19);
  expect([...selectDeclarations([], [catalog('a', 2, 100, false)], 100)]).toEqual([]);
});

test('a change while a catalog loads is read once more, and a running load is not doubled', async () => {
  const mcp = new McpTools(
    { mcpServers: [], instructions: [], skills: [], hooks: [], origins: {} },
    { nonce: () => 'fixture' } as never,
  );
  const reads: ReturnType<typeof Promise.withResolvers<string>>[] = [];
  const catalogs = mcpCatalogs(mcp, () => {
    reads.push(Promise.withResolvers<string>());
    return reads.at(-1)!.promise;
  });
  let changes = 0;
  catalogs.onChanged(() => changes++);
  catalogs.refresh('desk');
  catalogs.refresh('desk');
  const asked = catalogs.request('desk', new AbortController().signal);
  expect(reads).toHaveLength(1);
  reads[0]!.resolve('stale');
  await Bun.sleep(0);
  expect(reads).toHaveLength(2);
  reads[1]!.resolve('current');
  expect(await asked).toBe('current');
  expect(changes).toBe(1);
  catalogs.close();
});

const tool = (name: string, description = name): LiveTool => ({
  name,
  description,
  parameters: {},
});
const names = (tools: LiveTool[] = []) => tools.map(({ name }) => name);

function call(
  available: () => LiveTool[],
  updateTools: NonNullable<LiveAdapter['updateTools']>,
  fits?: (tools: LiveTool[]) => boolean,
  /** Whether a connected tool has no declaration, which decides about mcp_call. */
  leavesOut?: (offered: ReadonlySet<string>) => boolean,
) {
  const adapter: LiveAdapter = new RelayLive();
  adapter.updateTools = updateTools;
  const profile = effectiveConfig(
    [{ name: 'test', value: { config_version: 1, profile: { live: { adapter: 'fake' } } } }],
    false,
  ).values.profile;
  const owner = replaceableLive(() => ({
    adapter,
    adapterId: 'fixture',
    resolved: resolvedLive(profile),
    profile,
  }));
  const connect = (tools: LiveTool[]) =>
    owner.adapter.connect({
      providerGen: 1,
      history: [],
      instructions: profileText('fixture'),
      tools,
    });
  const voice = mcpVoiceTools(
    owner,
    () => true,
    available,
    (name) => name.split('__')[0],
    {
      ...(fits ? { fits } : {}),
      ...(leavesOut ? { spare: withoutSpareCall(leavesOut) } : {}),
    },
  );
  return { owner, connect, voice };
}

test('a late refusal keeps its tools out, also after a later replacement', async () => {
  let available = [tool('mcp_call')];
  const sent: string[][] = [];
  const refusals: (() => void)[] = [];
  const f = call(
    () => available,
    (tools, rejected) => {
      sent.push(names(tools));
      refusals.push(rejected);
      return 'current-call';
    },
  );
  f.connect(available);
  available = [tool('mcp_call'), tool('a__bad')];
  await f.voice.sync();
  available = [tool('mcp_call'), tool('a__bad'), tool('b__good')];
  await f.voice.sync();
  // The provider refuses the first replacement only now, and then the second one.
  refusals[0]!();
  refusals[1]!();
  await f.voice.sync();
  // Neither refused tool is sent again. The offer goes back to what the provider has.
  expect(sent).toEqual([['mcp_call', 'a__bad'], ['mcp_call', 'a__bad', 'b__good'], ['mcp_call']]);
  available = [...available, tool('c__new')];
  await f.voice.sync();
  expect(sent.at(-1)).toEqual(['mcp_call', 'c__new']);
  // A new connection of the conversation does not bring them back.
  f.connect(available);
  expect(names(f.owner.toolOffer()?.tools)).toEqual(['mcp_call', 'c__new']);
});

test('a refused replacement never drops a tool of OVH', async () => {
  let available = [tool('mcp_discover')];
  const sent: string[][] = [];
  let refuse!: () => void;
  const f = call(
    () => available,
    (tools, rejected) => {
      sent.push(names(tools));
      refuse = rejected;
      return 'current-call';
    },
  );
  f.connect(available);
  available = [tool('mcp_discover'), tool('a__bad')];
  await f.voice.sync();
  refuse();
  f.connect([tool('mcp_discover', 'changed'), tool('a__bad')]);
  expect(names(f.owner.toolOffer()?.tools)).toEqual(['mcp_discover']);
});

test('a found tool is direct only when the running call takes its declaration', async () => {
  for (const [status, direct] of [
    ['current-call', true],
    ['sent', true],
    ['next-call', false],
  ] as const) {
    let available = [tool('mcp_call')];
    const f = call(
      () => available,
      () => status,
    );
    f.connect(available);
    available = [tool('mcp_call'), tool('a__found')];
    expect([...(await f.voice.offerFound(['a__found']))]).toEqual(direct ? ['a__found'] : []);
  }
});

test('a tool that the provider refused is called through mcp_call', async () => {
  let available = [tool('mcp_call')];
  const f = call(
    () => available,
    (_tools, rejected) => {
      rejected();
      return 'current-call';
    },
  );
  f.connect(available);
  available = [tool('mcp_call'), tool('a__bad')];
  expect([...(await f.voice.offerFound(['a__bad']))]).toEqual([]);
});

test('a refusal adds mcp_call to the offer for the refused tool', async () => {
  let available = [tool('mcp_call')];
  const sent: string[][] = [];
  const f = call(
    () => available,
    (tools, rejected) => {
      sent.push(names(tools));
      if (names(tools).includes('a__bad')) rejected();
      return 'current-call';
    },
    undefined,
    (offered) => !offered.has('a__bad'),
  );
  f.connect([]);
  available = [tool('mcp_call'), tool('a__bad')];
  await f.voice.offerFound(['a__bad']);
  expect(sent).toEqual([['a__bad'], ['mcp_call']]);
  expect(names(f.owner.toolOffer()?.tools)).toEqual(['mcp_call']);
});

test('connected tools without room stay out of the start and of every replacement', async () => {
  let available = [tool('read'), tool('a__large')];
  const sent: string[][] = [];
  const f = call(
    () => available,
    (tools) => {
      sent.push(names(tools));
      return 'current-call';
    },
    (tools) => !tools.some(({ name }) => name === 'a__large'),
  );
  f.connect([tool('read')]);
  await f.voice.sync();
  available = [tool('read'), tool('a__large'), tool('b__small')];
  await f.voice.sync();
  expect(sent).toEqual([]);
});

test('instructions without room for connected tools start the call without them', () => {
  const profile = effectiveConfig(
    [{ name: 'test', value: { config_version: 1, profile: { live: { adapter: 'fake' } } } }],
    false,
  ).values.profile;
  const resolved = resolvedLive(profile);
  const limited = {
    ...resolved,
    capabilities: { ...resolved.capabilities, instructionLimit: 2000 },
  };
  const input = { adapter: 'gemini-live', agents: [], core: [], renewalRatio: 1 } as never;
  const large = tool('a__large', 'word '.repeat(4000));
  const tools = [tool('read'), large];
  const plan = planWithConnected(
    input,
    [{ source: 'rules', text: 'Answer briefly.' }],
    limited,
    { tools, hostedTools: [] },
    { connected: (name) => name === 'a__large' },
  );
  expect(names(plan.connection.tools)).toEqual(['read']);
});

test('client delegation allows a tool that a search found during the turn', () => {
  let definitions = [tool('mcp_discover')];
  const profile = { tools: { enabled: ['mcp_discover', 'mcp_call'] } };
  const allowed = callPolicy(
    { resolved: () => ({ needsDispatcher: true }), profile: () => profile } as never,
    { tools: { modelDefinitions: () => definitions, connected: () => true } } as never,
  );
  expect(allowed('desk__ask')).toBe(false);
  definitions = [...definitions, tool('desk__ask')];
  expect(allowed('desk__ask')).toBe(true);
});

test('the built-in agent keeps the tools of a connected server called agent', async () => {
  const offered = Promise.withResolvers<string[]>();
  const h = builtinHarness({
    model: {
      turn: (turn) => {
        offered.resolve(turn.tools.map(({ name }) => name));
        return Promise.resolve({ ...completed, toolCalls: [] });
      },
    },
  });
  for (const name of ['agent_list', 'agent__lookup'])
    h.registry.register({ ...definition(name, name, {}) }, () => Promise.resolve('ok'));
  h.backend.submit(h.submission);
  const seen = await offered.promise;
  expect(seen).toContain('agent__lookup');
  expect(seen).not.toContain('agent_list');
  h.close();
});

test('the permission for mcp_call covers a connected tool in client delegation', () => {
  const profile = (enabled: string[]) => ({ tools: { enabled } }) as never;
  const desk = tool('desk__ask');
  const allowed = (enabled: string[], connected: boolean, readOnly = false) =>
    clientToolAllowed(profile(enabled), desk, readOnly, undefined, connected);
  expect(allowed(['mcp_call'], true)).toBe(true);
  expect(allowed(['desk__ask'], true)).toBe(true);
  expect(allowed(['mcp_call'], false)).toBe(false);
  expect(allowed(['mcp_call'], true, true)).toBe(false);
  expect(allowed([], true)).toBe(false);
});
