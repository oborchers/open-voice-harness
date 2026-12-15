import type {
  CapabilityChange,
  CapabilitySearchSelection,
  CapabilitySkillTool,
  CapabilityTool,
  CodingAgentKind,
  ConfigLayer,
  RuntimeConfig,
} from '@ovh/core/contracts';
import { agentDefinitions } from '@ovh/agents';
import { builtinDefinitions } from '@ovh/tools';
import { hostedSearch, searchChoices } from '@ovh/live';
import { CapabilityConflict } from '../ingress/capabilities';
import { codingAgents } from './coding-agents';
import { interactiveBuiltins } from './builtin-approval';

type Profile = RuntimeConfig['profile'];
type Tools = NonNullable<Profile['tools']>;

export const skillToggleTools = [
  'skills_list',
  'skill_load',
] as const satisfies readonly CapabilitySkillTool[];
const excludedTools = ['web_search', 'http_result', 'task_tool_result', ...skillToggleTools];
/** The built-in tools the settings switch individually. */
export const toggleTools = builtinDefinitions
  .map(({ name }) => name)
  .filter((name) => !excludedTools.includes(name)) as CapabilityTool[];
const agentTools = agentDefinitions.map(({ name }) => name);
/** Connected agents need voice controls for their questions. */
export const answerTools = [
  'ask_answer',
  'request_answer',
  'message_defer',
  'message_resume',
  'conversation_updates',
  'inbox_read',
  'inbox_answer',
];

/** `answers` follows from connecting an agent and is not part of the wire change. */
export type LayerChange = CapabilityChange | { answers: true };

export interface OfferedTool {
  name: string;
  effect?: string;
}

export interface UnlockState {
  /** Effective profile including the current unlock layer. */
  profile: Profile;
  /** The unlock layer as stored, which this change rewrites. */
  layer: ConfigLayer;
  /** Every tool a profile without an explicit list currently offers. */
  offered: OfferedTool[];
  /** Coding agent clients are connected, so their questions must stay answerable. */
  connected: boolean;
  /** Client delegation grants only reading tools until the list names more. */
  readingByDefault: boolean;
}

interface Draft {
  profile: Profile;
  /** Undefined keeps the profile's "every tool" default. */
  enabled: Set<string> | undefined;
  tools: Partial<Tools>;
  agents: Record<string, NonNullable<Profile['agents']>[string]>;
  handWork: Set<string> | undefined;
  voiceWork: NonNullable<Profile['voice_agent_targets']>;
  changed: boolean;
}

/** The rule of client delegation: reading tools pass without being listed. */
const reads = ({ name, effect }: OfferedTool) => effect === 'read' && name !== 'agent_submit';

export function readingTool(name: string): boolean {
  return builtinDefinitions.some((tool) => tool.name === name && reads(tool));
}

/** The list that grants exactly what "every tool" granted before. */
function everything({ offered, readingByDefault }: UnlockState): string[] {
  // An offered definition knows its effect; unregistered built-ins fill the rest.
  const known = new Map<string, OfferedTool>(
    [...builtinDefinitions, ...agentDefinitions, ...offered].map((tool) => [tool.name, tool]),
  );
  return [...known.values()]
    .filter((tool) => !readingByDefault || reads(tool))
    .map(({ name }) => name);
}

function explicit(draft: Draft, state: UnlockState): Set<string> {
  draft.enabled ??= new Set(everything(state));
  draft.changed = true;
  return draft.enabled;
}

function toggle(draft: Draft, state: UnlockState, name: string, on: boolean): void {
  if (!draft.enabled && on && !state.readingByDefault) return;
  if (draft.enabled?.has(name) === on) return;
  const enabled = explicit(draft, state);
  if (on) enabled.add(name);
  else enabled.delete(name);
}

function addAgent(draft: Draft, state: UnlockState, name: CodingAgentKind): void {
  if (!draft.profile.agents?.[name]) draft.agents[name] = structuredClone(codingAgents[name]);
  for (const tool of agentTools) toggle(draft, state, tool, true);
}

function removeAgent(draft: Draft, state: UnlockState, name: CodingAgentKind): void {
  if (!draft.agents[name])
    throw new CapabilityConflict(`${name} is defined in your profile files. Remove it there.`);
  delete draft.agents[name];
  delete draft.voiceWork[name];
  if (draft.profile.agent_jobs?.agents?.includes(name)) setHandWork(draft, name, false);
  const others = Object.keys(draft.profile.agents ?? {}).filter((agent) => agent !== name);
  if (others.length || Object.keys(draft.agents).length) return;
  for (const tool of agentTools)
    if (
      !['conversation_updates', 'inbox_read', 'inbox_answer'].includes(tool) &&
      !(state.connected && answerTools.includes(tool))
    )
      toggle(draft, state, tool, false);
}

function setHandWork(draft: Draft, name: string, on: boolean): void {
  draft.handWork ??= new Set(draft.profile.agent_jobs?.agents ?? []);
  if (on) draft.handWork.add(name);
  else draft.handWork.delete(name);
}

function builtinSearch(selection: Extract<CapabilitySearchSelection, { mode: 'builtin' }>) {
  const { provider, base_url: baseUrl, api_key: key } = selection;
  const choice = searchChoices.find(({ id }) => id === provider);
  if (!choice) throw new CapabilityConflict(`Unknown search provider: ${provider}`);
  if (choice.needs === 'key') return { provider, api_key: key ?? `secret:${provider}` };
  if (!baseUrl) throw new CapabilityConflict(`${choice.label} needs the URL of your instance.`);
  return { provider, base_url: baseUrl };
}

function setSearch(draft: Draft, state: UnlockState, selection: CapabilitySearchSelection): void {
  const local = selection.mode === 'builtin' ? builtinSearch(selection) : undefined;
  draft.tools.search_backend =
    selection.mode === 'off'
      ? 'disabled'
      : selection.mode === 'hosted'
        ? hostedSearch.backend
        : 'builtin';
  if (local) {
    draft.tools.search = local;
    toggle(draft, state, 'request_answer', true);
  } else delete draft.tools.search;
  draft.changed = true;
  // A configured local search stays registered while every tool is enabled.
  if (selection.mode !== 'off') toggle(draft, state, 'web_search', true);
  else if (draft.enabled || draft.profile.tools?.search) toggle(draft, state, 'web_search', false);
}

function draftOf({ profile, layer }: UnlockState): Draft {
  const enabled = profile.tools?.enabled;
  return {
    profile,
    enabled: enabled && new Set(enabled),
    tools: structuredClone(layer.profile?.tools ?? {}),
    agents: structuredClone(layer.profile?.agents ?? {}),
    handWork: undefined,
    voiceWork: { ...layer.profile?.voice_agent_targets },
    changed: false,
  };
}

function layerOf(draft: Draft, previous: ConfigLayer): ConfigLayer {
  const tools = {
    ...draft.tools,
    ...(draft.changed && draft.enabled ? { enabled: [...draft.enabled] } : {}),
  };
  const jobs = draft.handWork
    ? { ...previous.profile?.agent_jobs, agents: [...draft.handWork] }
    : previous.profile?.agent_jobs;
  return {
    ...previous,
    config_version: 1,
    profile: {
      ...previous.profile,
      ...(Object.keys(tools).length ? { tools } : {}),
      agents: draft.agents,
      ...(jobs ? { agent_jobs: jobs } : {}),
      ...(previous.profile?.voice_agent_targets || Object.keys(draft.voiceWork).length
        ? { voice_agent_targets: draft.voiceWork }
        : {}),
    },
  };
}

export function mcpToolGrants(tools: NonNullable<CapabilityChange['tools']>): string[] {
  return [
    ...(tools.mcp_discover ? ['mcp_discover', 'mcp_list'] : []),
    ...(tools.mcp_call ? ['mcp_call'] : []),
    ...(tools.mcp_call || tools.mcp_tasks ? ['mcp_tasks'] : []),
    ...(tools.mcp_discover || tools.mcp_call || tools.mcp_result ? ['mcp_result'] : []),
  ];
}

function setTools(
  draft: Draft,
  state: UnlockState,
  tools: NonNullable<CapabilityChange['tools']>,
): void {
  for (const name of [...toggleTools, ...skillToggleTools]) {
    const on = tools[name];
    if (on !== undefined) toggle(draft, state, name, on);
    if (on && interactiveBuiltins.has(name)) toggle(draft, state, 'request_answer', true);
  }
  for (const name of mcpToolGrants(tools)) toggle(draft, state, name, true);
}

function setVoiceWork(draft: Draft, voiceWork: NonNullable<CapabilityChange['voiceWork']>) {
  for (const [name, on] of Object.entries(voiceWork)) {
    if (!Object.hasOwn(draft.profile.agents ?? {}, name) && !Object.hasOwn(draft.agents, name))
      throw new CapabilityConflict(`Add ${name} before enabling voice handoffs.`);
    draft.voiceWork = { ...draft.voiceWork, [name]: on };
  }
}

/** Rewrites only the keys the change touches. Lists replace those of lower layers. */
export function unlockLayer(state: UnlockState, input: LayerChange): ConfigLayer {
  const draft = draftOf(state);
  if ('answers' in input) {
    for (const tool of answerTools) toggle(draft, state, tool, true);
    return layerOf(draft, state.layer);
  }
  const change = input;
  setTools(draft, state, change.tools ?? {});
  for (const [name, on] of Object.entries(change.agents ?? {})) {
    if (on) addAgent(draft, state, name as CodingAgentKind);
    else removeAgent(draft, state, name as CodingAgentKind);
  }
  for (const [name, on] of Object.entries(change.handWork ?? {})) {
    if (on && !draft.profile.agents?.[name] && !draft.agents[name])
      throw new CapabilityConflict(`Add ${name} before it can receive work.`);
    setHandWork(draft, name, on);
  }
  setVoiceWork(draft, change.voiceWork ?? {});
  if (change.search) setSearch(draft, state, change.search);
  return layerOf(draft, state.layer);
}
