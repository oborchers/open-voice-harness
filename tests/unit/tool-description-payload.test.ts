import { expect, test } from 'bun:test';
import { agentDefinitions } from '@ovh/agents';
import { profileText } from '@ovh/core';
import type { LiveConnect, LiveSocketFactory, LiveTool, ToolBoundary } from '@ovh/core/contracts';
import { GptLive } from '@ovh/live';
import { builtinDefinitions, Tools } from '@ovh/tools';
import { geminiSetup } from '../../packages/live/src/gemini-setup';
import { offeringAgents } from '../../packages/agents/src/agent-choice';
import type { AgentToolService } from '../../packages/agents/src/status';
import { instructionReaderDefinition } from '../../packages/server/src/bootstrap/instruction-reader';
import { agentJobTools } from '../../packages/server/src/ingress/generated/agent-job-tools';
import { messageTools } from '../../packages/server/src/ingress/generated/message-tools';
import { mcpDefinitions } from '../../packages/tools/src/generated/mcp';
import { fieldDescriptions, undescribed } from '../../scripts/tool-descriptions';

const agents = { names: () => ['example'] } as unknown as AgentToolService;
const declared: LiveTool[] = [
  ...builtinDefinitions,
  ...agentDefinitions.map((definition) => offeringAgents(definition, agents)),
  ...Object.values(mcpDefinitions),
  instructionReaderDefinition(2),
];

/** The declarations as the runtime registry hands them to a Live adapter. */
function offered(): LiveTool[] {
  const registry = new Tools({} as ToolBoundary);
  for (const definition of declared) registry.register(definition, () => Promise.resolve(null));
  return registry.definitions();
}

async function sent(connect: (socket: LiveSocketFactory, input: LiveConnect) => void) {
  const frames: string[] = [];
  connect(
    {
      open(events) {
        queueMicrotask(() => events.open());
        return {
          send(raw) {
            frames.push(raw);
            return true;
          },
          close() {},
        };
      },
    },
    {
      model: 'fixture',
      instructions: profileText('Core prompt'),
      history: [],
      providerGen: 0,
      tools: offered(),
    },
  );
  await Promise.resolve();
  return JSON.parse(frames[0]!) as unknown;
}

function expectDescriptions(payload: { name: string; description: string; schema: unknown }[]) {
  const summary = (name: string, description: unknown, schema: unknown) => ({
    name,
    description,
    fields: fieldDescriptions(schema),
  });
  expect(payload.map((tool) => summary(tool.name, tool.description, tool.schema))).toEqual(
    declared.map((tool) => summary(tool.name, tool.description, tool.parameters)),
  );
  expect(undescribed(payload.map((tool) => ({ ...tool, parameters: tool.schema })))).toEqual([]);
}

test('every own description reaches the GPT-Live Responses backend', async () => {
  const frame = (await sent((socket, input) =>
    new GptLive(socket).connect({ ...input, options: { backendModel: 'fixture' } }),
  )) as {
    session: {
      delegation: { responses: { tools: (LiveTool & { parameters: unknown })[] } };
    };
  };
  expectDescriptions(
    frame.session.delegation.responses.tools.map(({ name, description, parameters }) => ({
      name,
      description,
      schema: parameters,
    })),
  );
});

test('every own description reaches Gemini Live', () => {
  const { tools } = geminiSetup({
    model: 'gemini-live-1',
    instructions: profileText('Core prompt'),
    history: [],
    providerGen: 0,
    tools: offered(),
  });
  const payload = tools as { name: string; description: string; parameters: unknown }[];
  expectDescriptions(
    payload.map((tool) => ({
      name: tool.name,
      description: tool.description,
      schema: tool.parameters,
    })),
  );
});

test('outside MCP clients receive every description, also behind references', () => {
  const tools = [...messageTools, ...agentJobTools].map(({ name, description, inputSchema }) => ({
    name,
    description,
    parameters: inputSchema,
  }));
  expect(undescribed(tools)).toEqual([]);
});
