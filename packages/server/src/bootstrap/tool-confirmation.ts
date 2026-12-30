import { voiceToolName } from '@ovh/core/contracts';
import type { ExternalEnvelope, JsonValue } from '@ovh/core/contracts';

/**
 * Whether the result of a voice call confirms that something was passed on: a tool of an MCP
 * server that does not only read, or a task that an own agent accepted. A failed, abandoned,
 * unknown or still open outcome confirms nothing.
 */
export function passedOn(
  name: string,
  input: JsonValue,
  result: ExternalEnvelope,
  writes: (name: string) => boolean,
): boolean {
  const { status, result: value } = JSON.parse(result.text) as {
    status: string;
    result: JsonValue;
  };
  if (status !== 'succeeded') return false;
  const reply = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const tool = voiceToolName(name, input);
  if (tool === 'agent_submit') return reply['state'] === 'accepted';
  // A request that is repeated after a lost reply is not confirmed yet.
  return writes(tool) && reply['status'] !== 'dispatching' && reply['delivery'] !== 'not_sent';
}
