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
    return Object.keys(profile.agents ?? {}).some((agent) =>
      voiceAgentTargetAllowed(profile, agent),
    );
  const target =
    input && typeof input === 'object' && !Array.isArray(input) ? input['agent'] : undefined;
  if (typeof target !== 'string') return false;
  // A name that is no agent starts nothing. Its handler answers with the next step.
  return !Object.hasOwn(profile.agents ?? {}, target) || voiceAgentTargetAllowed(profile, target);
}

export function voiceAgentTargetAllowed(profile: Profile, agent: string): boolean {
  const overrides = profile.voice_agent_targets ?? {};
  return Object.hasOwn(overrides, agent)
    ? Object.hasOwn(profile.agents ?? {}, agent) && overrides[agent] === true
    : agentJobTargetAllowed(profile, agent);
}
