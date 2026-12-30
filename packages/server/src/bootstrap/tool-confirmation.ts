import { voiceToolName } from '@ovh/core/contracts';
import type { ExternalEnvelope, JsonValue } from '@ovh/core/contracts';

/**
 * What a writing call came to: a tool of an MCP server that does not only read, or a task for an
 * own agent. It is passed on once the server or the agent accepted it. A failed or unknown
 * outcome is not. A reading call says nothing, so it returns nothing.
 */
export function passedOn(
  name: string,
  input: JsonValue,
  result: ExternalEnvelope,
  writes: (name: string) => boolean,
): boolean | undefined {
  const tool = voiceToolName(name, input);
  if (tool !== 'agent_submit' && !writes(tool)) return;
  const { status, result: value } = JSON.parse(result.text) as {
    status: string;
    result: JsonValue;
  };
  if (status !== 'succeeded') return false;
  const reply = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  if (tool === 'agent_submit') return reply['state'] === 'accepted';
  // A request that is repeated after a lost reply is not confirmed yet.
  return reply['status'] !== 'dispatching' && reply['delivery'] !== 'not_sent';
}
