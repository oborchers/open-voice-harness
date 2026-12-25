import type { JsonValue, LiveTool } from '@ovh/core/contracts';
import type { AgentToolService } from './status';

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
        agent: { type: 'string', enum: names, description: schema.properties.agent.description },
      },
    },
  };
}

/** Reports a wrong agent name first: a model that made it up may fill other fields too. */
export async function configuredAgent(
  agents: AgentToolService,
  name: string,
  run: () => JsonValue | Promise<JsonValue>,
): Promise<JsonValue> {
  agents.assertConfigured(name);
  return await run();
}
