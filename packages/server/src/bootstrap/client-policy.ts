import type { JsonValue, RuntimeConfig } from '@ovh/core/contracts';

/** Deliberately closed first experiment. Unknown and dynamic tools are unavailable. */
export const clientReadTools = ['read', 'glob', 'grep', 'web_fetch', 'web_search'];
const observations = ['agent_list', 'agent_tasks', 'agent_status', 'agent_result'];
export function clientToolAllowed(
  profile: RuntimeConfig['profile'],
  name: string,
  input?: JsonValue,
): boolean {
  if (clientReadTools.includes(name) || observations.includes(name)) return true;
  if (name !== 'agent_submit') return false;
  if (input === undefined) return true;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const agent = input['agent'];
  return typeof agent === 'string' && profile.agents?.[agent]?.backend === 'builtin';
}
