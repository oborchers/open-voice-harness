import { InputError } from '@ovh/core/contracts';
import type { JsonValue, LiveTool } from '@ovh/core/contracts';
import type { AgentToolService } from './status';

const elsewhere =
  'Nothing was sent. The name can also be a session or service of an MCP server: search with mcp_list and mcp_discover before you say that it cannot be reached.';

/**
 * Offers the configured agents as the only choices. Agents are registered once per runtime, so the
 * list holds as long as the tool does. Arguments are still checked against the wider schema, which
 * lets a wrong name reach the error that names the next step.
 */
export function offeringAgents(definition: LiveTool, agents: AgentToolService): LiveTool {
  const names = agents.names();
  if (definition.name !== 'agent_submit' || !names.length) return definition;
  const schema = definition.parameters as { properties: { agent: { description: string } } };
  return {
    ...definition,
    parameters: {
      ...schema,
      properties: {
        ...schema.properties,
        // No type beside anyOf: a provider may then ignore the choices.
        agent: {
          description: schema.properties.agent.description,
          anyOf: [{ type: 'string', enum: names }, { type: 'null' }],
        },
      },
    },
  };
}

/** Says where else to look when the named agent does not exist and MCP servers can be searched. */
export async function namingAgent(
  ports: { agents: AgentToolService; mcpSearch?: ((spoken: boolean) => boolean) | undefined },
  name: string,
  /** Asked by the voice model, which keeps the tools that its call started with. */
  spoken: boolean,
  run: () => JsonValue | Promise<JsonValue>,
): Promise<JsonValue> {
  try {
    // A wrong name is the first thing to report: a model that made it up may fill other fields too.
    ports.agents.assertConfigured(name);
    return await run();
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !ports.mcpSearch?.(spoken) ||
      ports.agents.names().includes(name)
    )
      throw error;
    throw new InputError(`${error.message}. ${elsewhere}`);
  }
}
