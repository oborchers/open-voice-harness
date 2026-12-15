import type { JsonValue, LiveTool, RuntimeConfig } from '@ovh/core/contracts';
import { agentJobTargetAllowed } from './agent-jobs';

type Profile = RuntimeConfig['profile'];

export function clientToolAllowed(
  profile: Profile,
  tool: LiveTool,
  readOnly = false,
  input?: JsonValue,
): boolean {
  const operation = tool.name === 'agent_working_folder' ? 'agent_submit' : tool.name;
  if (operation !== 'agent_submit' && tool.effect === 'read') return true;
  if (readOnly || !profile.tools?.enabled?.includes(operation)) return false;
  return operation !== 'agent_submit' || submissionAllowed(profile, input);
}

function submissionAllowed(profile: Profile, input: JsonValue | undefined): boolean {
  if (input === undefined)
    return (
      profile.agent_jobs?.agents?.some((agent) => agentJobTargetAllowed(profile, agent)) === true
    );
  const target =
    input && typeof input === 'object' && !Array.isArray(input) ? input['agent'] : undefined;
  return typeof target === 'string' && agentJobTargetAllowed(profile, target);
}
