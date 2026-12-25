import { expect, test } from 'bun:test';
import { agentDefinitions } from '@ovh/agents';
import { effectiveConfig, externalEnvelope, parseAgentResultInput, profileText } from '@ovh/core';
import type { JsonValue, LiveConnect, LiveTool, ToolBoundary } from '@ovh/core/contracts';
import { sdkModelProvider } from '@ovh/live';
import { builtinDefinitions, providerSchema, Tools } from '@ovh/tools';
import { offeringAgents } from '../../packages/agents/src/agent-choice';
import type { AgentToolService } from '../../packages/agents/src/status';
import { geminiSetup } from '../../packages/live/src/gemini-setup';
import { hasOptionalFields } from '../../packages/live/src/openai-strict';
import { gptDelegation } from '../../packages/live/src/protocol';
import { instructionReaderDefinition } from '../../packages/server/src/bootstrap/instruction-reader';
import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';
import { mcpDefinitions } from '../../packages/tools/src/generated/mcp';
import { omitNulls } from '../../packages/tools/src/optional-fields';
import { registerTaskResult } from '../../packages/tools/src/task-result';
import { modelTurn } from '../model-turn';
import { rejects } from '../rejections';
import { harness } from './helpers';

const agents = { names: () => ['example'] } as unknown as AgentToolService;
const own: LiveTool[] = [
  ...builtinDefinitions,
  ...agentDefinitions.map((definition) => offeringAgents(definition, agents)),
  ...Object.values(mcpDefinitions),
  instructionReaderDefinition(2),
];

type Schema = { [key: string]: JsonValue };

/** The smallest value a schema takes. With `nulls`, every optional field is there as null. */
function sample(schema: Schema, nulls: boolean): JsonValue {
  const values = schema['enum'] as JsonValue[] | undefined;
  if (values) return values[0]!;
  const type = [schema['type']].flat()[0];
  if (type === 'string') return 'x'.repeat((schema['minLength'] as number | undefined) ?? 1);
  if (type === 'integer') return (schema['minimum'] as number | undefined) ?? 1;
  if (type === 'array') return [];
  const required = (schema['required'] ?? []) as string[];
  return Object.fromEntries(
    Object.entries((schema['properties'] ?? {}) as { [key: string]: Schema }).flatMap(
      ([name, field]) => {
        if (required.includes(name)) return [[name, sample(field, nulls)]];
        return nulls ? [[name, null]] : [];
      },
    ),
  );
}

function registry(boundary = {} as ToolBoundary): Tools {
  const tools = new Tools(boundary);
  for (const definition of own) tools.register(definition, (input) => Promise.resolve(input));
  return tools;
}

const connect = (tools: LiveTool[]): LiveConnect => ({
  model: 'fixture',
  instructions: profileText('Core prompt'),
  history: [],
  providerGen: 0,
  tools,
});

function gptTools(functionStrict?: boolean) {
  const delegation = gptDelegation({
    ...connect(registry().definitions()),
    options: {
      backendModel: 'fixture',
      ...(functionStrict === undefined ? {} : { provider: { functionStrict } }),
    },
  });
  if (delegation.type !== 'responses') throw new Error('Expected a Responses backend');
  return delegation.responses.tools as unknown as (LiveTool & { strict?: boolean })[];
}

test('every own tool reaches Gemini Live with its schema as written', () => {
  const profile = effectiveConfig([], false).values.profile;
  profile.live = { adapter: 'gemini-live' };
  const live = liveRegistry();
  expect(live.resolveLive(profile).resolved.canonicalTools).toBe(true);
  live.close();
  const { setup } = geminiSetup(connect(registry().definitions()));
  const declarations = setup.tools![0] as {
    functionDeclarations: { name: string; parametersJsonSchema: JsonValue }[];
  };
  expect(
    declarations.functionDeclarations.map((tool) => [tool.name, tool.parametersJsonSchema]),
  ).toEqual(own.map((tool) => [tool.name, tool.parameters]));
});

test('every own tool takes a call with its required fields, and null like a missing field', () => {
  const tools = registry();
  expect(tools.unavailable).toEqual([]);
  for (const { name, parameters } of own) {
    const minimal = sample(parameters as Schema, false);
    const nulls = sample(parameters as Schema, true);
    expect([name, tools.validateArguments(name, minimal)]).toEqual([name, true]);
    expect([name, tools.validateArguments(name, nulls)]).toEqual([name, true]);
    expect([name, omitNulls(parameters, nulls)]).toEqual([name, minimal]);
  }
  // The job tools share their schema with the HTTP API, which keeps accepting null.
  const task = { task_id: 'task_00000000000000000000000000' };
  expect(parseAgentResultInput({ ...task, offset: null, length: null, view: null })).toBeDefined();
  expect(parseAgentResultInput(task)).toBeDefined();
});

test('own tools require only what every call needs', () => {
  const required = Object.fromEntries(
    own.map(({ name, parameters }) => [name, (parameters as Schema)['required']]),
  );
  expect(required).toMatchObject({
    artifact: ['action'],
    status: [],
    answer: ['id'],
    agent_submit: ['prompt', 'idempotency_key'],
    mcp_context: ['server', 'action'],
    read: ['path'],
    // Null means every open item here, so the caller of the tool has to say it.
    message_defer: ['msg_id'],
  });
});

test('GPT-Live says strict false only where a field may be left out', () => {
  const tools = gptTools();
  for (const { name, parameters, strict } of tools) {
    const expected = hasOptionalFields(parameters) ? false : undefined;
    expect([name, strict]).toEqual([name, expected]);
  }
  expect(tools.find(({ name }) => name === 'artifact')?.strict).toBe(false);
  expect(tools.find(({ name }) => name === 'bash')).not.toHaveProperty('strict');
});

test('configured strict mode requires every field and reads its nulls as left out', () => {
  const tools = registry();
  for (const { name, parameters, strict } of gptTools(true)) {
    expect([name, strict, providerSchema(parameters)]).toEqual([name, true, true]);
    const strictCall = sample(parameters as Schema, false) as Schema;
    const declared = own.find((tool) => tool.name === name)!.parameters as Schema;
    for (const field of Object.keys(strictCall))
      if (!(declared['required'] as string[]).includes(field)) strictCall[field] = null;
    expect([name, tools.validateArguments(name, strictCall)]).toEqual([name, true]);
  }
  expect(gptTools(false).every(({ strict }) => strict === false)).toBe(true);
});

test('the text model on the Responses API keeps optional fields optional', async () => {
  let body = '';
  const model = sdkModelProvider({
    config: { adapter: 'openai', model: 'fixture' },
    http: (_url, init) => {
      body = init?.body as string;
      return Promise.reject(new Error('No unit network'));
    },
    key: () => Promise.resolve('fixture-key'),
    maxRetries: 0,
  });
  await rejects(
    model.turn({ ...modelTurn(), tools: own }, new AbortController().signal),
    'No unit network',
  );
  const { tools } = JSON.parse(body) as { tools: { name: string; strict?: boolean }[] };
  expect(tools.map(({ name, strict }) => [name, strict])).toEqual(
    own.map(({ name }) => [name, false]),
  );
});

test('a handler gets no null for a field that was left out, an external tool gets it as sent', async () => {
  const { store, ids } = harness();
  const session = store.create('/test').id;
  const tools = registry({
    envelope: (input) => externalEnvelope(store, session, input),
    now: () => '2026-12-11T00:00:00.000Z',
    next: () => ids.next('call'),
    before: () => Promise.resolve({ allowed: true, reason: '' }),
    event() {},
  });
  const parameters = {
    type: 'object',
    additionalProperties: false,
    properties: { note: { type: ['string', 'null'] } },
    required: [],
  };
  tools.registerExternal(
    { name: 'outside', description: 'External', parameters },
    (input) => Promise.resolve(input),
    'mcp:fixture/outside',
  );
  const artifact = tools.lookup({} as Parameters<Tools['lookup']>[0], 'artifact', true)!;
  expect(await artifact.handler({ action: 'open', id: null, offset: null })).toEqual({
    action: 'open',
  });
  const outside = tools.lookup({} as Parameters<Tools['lookup']>[0], 'outside', true)!;
  expect(await outside.handler({ note: null })).toEqual({ note: null });
  store.close();
});

test('a task reads its earlier results without saying where to start', async () => {
  const tools = new Tools({} as ToolBoundary);
  const result = { id: 'call_fixture', text: 'x'.repeat(20_000) } as never;
  registerTaskResult(tools, () => [{ name: 'read', result }]);
  const reader = tools.lookup(
    {} as Parameters<Tools['lookup']>[0],
    'task_tool_result',
    true,
    true,
  )!;
  const context = { taskId: 'task_fixture' } as never;
  expect(await reader.handler({}, undefined, context)).toEqual({
    content: [{ name: 'read', id: 'call_fixture', length: 20_000 }],
    nextOffset: null,
  });
  const nulls = { id: null, offset: null, length: null };
  expect(await reader.handler(nulls, undefined, context)).toEqual(
    await reader.handler({}, undefined, context),
  );
  expect(await reader.handler({ id: 'call_fixture' }, undefined, context)).toMatchObject({
    nextOffset: 16_000,
  });
  expect(
    await reader.handler({ id: 'call_fixture', offset: 16_000, length: 5000 }, undefined, context),
  ).toMatchObject({ nextOffset: null });
  expect(() => reader.handler({ id: 'call_unknown' }, undefined, context)).toThrow(
    'Unknown result reference',
  );
  expect(() => reader.handler({}, undefined, {})).toThrow('originating task');
});
