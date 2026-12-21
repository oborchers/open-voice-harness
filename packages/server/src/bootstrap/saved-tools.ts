import type { ConfigLayer } from '@ovh/core/contracts';

/** Tool names that the voice model's two tools `answer` and `status` replaced. */
const replaced = new Map([
  ['request_answer', 'answer'],
  ['ask_answer', 'answer'],
  ['inbox_answer', 'answer'],
  ['agent_steer', 'answer'],
  ['agent_tasks', 'status'],
  ['agent_status', 'status'],
  ['agent_result', 'status'],
  ['mcp_tasks', 'status'],
  ['mcp_result', 'status'],
  ['inbox_read', 'status'],
]);

/**
 * Rewrites the tool list that Settings saved. Undefined when the layer has no old name.
 * A profile file that someone wrote by hand is never rewritten.
 */
export function renameSavedTools(layer: ConfigLayer): ConfigLayer | undefined {
  const tools = layer.profile?.tools;
  if (!tools?.enabled?.some((name) => replaced.has(name))) return;
  const enabled = [...new Set(tools.enabled.map((name) => replaced.get(name) ?? name))];
  return { ...layer, profile: { ...layer.profile, tools: { ...tools, enabled } } };
}
