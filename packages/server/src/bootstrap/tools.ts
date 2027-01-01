import { searchBackends } from '@ovh/live';
import { externalEnvelope, parseHooks, EffectGate } from '@ovh/core';
import type { Store } from '@ovh/core';
import type {
  EffectiveConfig,
  ForwardedAttachment,
  ResultImageKeeper,
  SessionId,
  JsonValue,
  SearchBackend,
  SearchHttp,
  PreToolInput,
  ToolBoundary,
  ResolvedSources,
  PendingInput,
} from '@ovh/core/contracts';
import { Tools, builtins, McpTools } from '@ovh/tools';
import type { SourceLayer } from '@ovh/tools';
import { clock, identity, readLayer } from '../platform/runtime';
import { ToolRuntime } from '../platform/tool-runtime';
import { loadSources, workspaceRules } from './sources';
import { workspaceSkills } from './skill-settings';
import { builtinExecutor } from './search';
import type { SecretOptions } from '../platform/secrets';
import { preTool } from '../platform/tool-process';
import { installHttp } from './http';
import { builtinApproval } from './builtin-approval';
import { diagnosedMcp, installMcpTools, mcpReload, type RemoteTaskTiming } from './tools-mcp';
import { installSourceTools, searchCatalog, sourceTools } from './tools-sources';
import { loadedSkill } from './loaded-skill';
import type { McpConnections } from './mcp-connections';
import { mcpCatalogs } from './mcp-loading';
import { namingUndeclared } from './mcp-search-note';

function hookLayers(loaded: { cwd: string; home: string; config: EffectiveConfig }): SourceLayer[] {
  const { config, cwd, home } = loaded;
  const layers: SourceLayer[] = [
    {
      name: 'global',
      trusted: true,
      sources: {
        instructions: [],
        skills: [],
        mcpServers: [],
        hooks: parseHooks(readLayer(`${home}/hooks.toml`) ?? { config_version: 1 }).pre_tool ?? [],
      },
    },
  ];
  if (config.projectTrusted)
    layers.push({
      name: 'project',
      trusted: true,
      sources: {
        instructions: [],
        skills: [],
        mcpServers: [],
        hooks:
          parseHooks(readLayer(`${cwd}/.ovh/hooks.toml`) ?? { config_version: 1 }).pre_tool ?? [],
      },
    });
  return layers;
}
function toolBoundary(
  store: Store,
  sessionId: SessionId,
  runtime: ToolRuntime,
  sources: ResolvedSources,
  cwd: string,
): ToolBoundary {
  return {
    envelope: (input) => externalEnvelope(store, sessionId, input),
    batch: (work) => store.transaction(work),
    now: () => clock.now(),
    next: () => identity.next('call'),
    event: (type, data) => store.recordEvent(sessionId, type, data),
    failure: (failure) => store.runtimeFailure(sessionId, failure),
    diagnostic: (type, data, error) => store.diagnostic(sessionId, type, data, 'error', error),
    before: async (callId, name, input, { source, approvalKey }, signal) => {
      const decision = await preTool(
        sources.hooks,
        runtime.processes,
        {
          schema: 1,
          callId,
          sessionId,
          toolName: name,
          qualifiedName: name,
          source,
          ...(approvalKey ? { approvalKey } : {}),
          arguments: input,
          workingFolder: cwd,
        } satisfies PreToolInput,
        (source, value) => {
          externalEnvelope(store, sessionId, {
            id: callId,
            source,
            kind: 'hook_result',
            time: clock.now(),
            text: JSON.stringify(value),
          });
        },
        signal,
      );
      if (!decision.allowed || decision.reason)
        externalEnvelope(store, sessionId, {
          id: callId,
          source: decision.source,
          kind: 'hook_result',
          time: clock.now(),
          text: JSON.stringify(decision),
        });
      return decision;
    },
  };
}
type ForwardedList = (input: JsonValue) => ForwardedAttachment[];

function newGate(
  options: Omit<ConstructorParameters<typeof EffectGate>[0], 'identity'>,
  mcp: McpTools,
  toolSkill: ReturnType<typeof loadedSkill>,
) {
  return new EffectGate({
    ...options,
    identity,
    toolSource: (name) => mcp.source(name),
    toolDisplayName: (name) => mcp.displayName(name),
    toolSkill,
  });
}
/** Tools that come with another tool of an explicit list: a preview, and the past beside status. */
function withCompanions(enabled: string[] | undefined): string[] | undefined {
  if (!enabled) return;
  return [
    ...enabled,
    ...(enabled.includes('agent_submit') ? ['agent_working_folder'] : []),
    ...(enabled.includes('status') ? ['recall'] : []),
  ];
}

function contextEnvelope(boundary: ToolBoundary, text: string) {
  return boundary.envelope({
    id: boundary.next(),
    source: 'builtin:context',
    kind: 'tool_result',
    time: boundary.now(),
    text,
  });
}

function localSources(
  loaded: Parameters<typeof workspaceSkills>[0],
  rules: Parameters<typeof loadSources>[2],
  skills: Parameters<typeof loadSources>[3],
  connections: McpConnections | undefined,
) {
  return loadSources(loaded, hookLayers(loaded), rules, skills, connections?.sources(loaded));
}

export function toolServices(
  store: Store,
  sessionId: SessionId,
  loaded: Parameters<typeof workspaceSkills>[0],
  backends: ReadonlyMap<string, SearchBackend> = searchBackends,
  ports: {
    secrets?: Omit<SecretOptions, 'home'>;
    searchHttp?: SearchHttp;
    rules?: ReturnType<typeof workspaceRules>;
    skills?: ReturnType<typeof workspaceSkills>;
    remoteTaskTiming?: RemoteTaskTiming;
    mcpConnections?: McpConnections;
  } = {},
) {
  const { config, cwd } = loaded;
  const profile = config.values.profile;
  const rules = ports.rules ?? workspaceRules(loaded);
  const skills = ports.skills ?? workspaceSkills(loaded);
  const connections = ports.mcpConnections;
  const local = localSources(loaded, rules.current(), skills.current(), connections);
  const { sources } = local;
  const diagnostic = (message: string) =>
    store.recordEvent(sessionId, 'sources.diagnostic', { message });
  sources.diagnostics?.forEach(diagnostic);
  const runtime = new ToolRuntime(cwd, profile);
  const boundary = toolBoundary(store, sessionId, runtime, sources, cwd);
  const approval = builtinApproval({ store, sessionId, loaded });
  const tools = new Tools(boundary, withCompanions(profile.tools?.enabled));
  const { mcp, closeMcp, remoteTasks } = diagnosedMcp(loaded, sources, store, sessionId, ports);
  let gate: EffectGate;
  const stopWatching = installMcpTools(mcp, tools, () => gate, { sources, loaded, connections });
  config.mcp = { ...sources, instructions: [], skills: [], hooks: [] };
  builtins(
    tools,
    profile,
    builtinExecutor({ profile, store, sessionId, home: loaded.home, ports, mcp, runtime }),
  );
  const http = installHttp(tools, loaded, ports.secrets, { store, sessionId });
  const ruleState = sourceTools(tools, { rules, skills }, local.catalog, config, diagnostic);
  installSourceTools(tools, store, sessionId, ruleState.skillCatalog, mcp);
  const hostedTools = searchCatalog(profile, tools, backends);
  const catalogs = mcpCatalogs(mcp, mcpReload(mcp, boundary, approval, profile.tools?.enabled));
  return {
    reloadMcpTools: catalogs.request,
    mcpCatalogs: catalogs,
    envelope: (text: string) => contextEnvelope(boundary, text),
    tools,
    beforePermission: permissionBoundary(boundary),
    beforeAgentOperation: (name: string, input: JsonValue) =>
      boundary.before(boundary.next(), name, input, { source: `agent-job:${name}` }),
    httpBridge: http.bridge,
    approval,
    createGate: (attachments?: ForwardedList, images?: ResultImageKeeper) =>
      newGate(
        { store, sessionId, executor: tools, boundary, approval, attachments, images },
        mcp,
        loadedSkill(ruleState.skillCatalog, cwd),
      ),
    bind(effectGate: EffectGate) {
      gate = effectGate;
      return bindTools(tools, gate, () => {
        stopWatching?.();
        catalogs.close();
        closeMcp();
        gate.close();
        runtime.close();
        http.close();
      });
    },
    mcp,
    remoteTasks,
    sources,
    ruleState,
    runtime,
    hostedTools,
    voiceTools: { ...offeredTools(tools, mcp), hostedTools, ...atStart(ruleState, remoteTasks) },
  };
}

/** A start of a call also asks the other systems once about their open tasks. */
function atStart(
  { voice }: ReturnType<typeof sourceTools>,
  remoteTasks: ReturnType<typeof diagnosedMcp>['remoteTasks'],
) {
  return {
    ...voice,
    startCall() {
      voice.startCall();
      remoteTasks.check();
    },
  };
}

function offeredTools(tools: Tools, mcp: McpTools) {
  return {
    named: namingUndeclared((offered) => mcp.undeclared(offered)),
    definitions: () => tools.definitions(),
    connected: (name: string) => tools.connected(name),
    /** Set when the running connection started without connected tools for lack of room. */
    room: { exceeded: false },
  };
}

function bindTools(tools: Tools, gate: EffectGate, close: () => void) {
  return {
    register: tools.register.bind(tools),
    definitions: tools.definitions.bind(tools),
    unavailable: tools.unavailable,
    invoke: gate.invoke.bind(gate),
    cancel: gate.cancel.bind(gate),
    close,
  };
}

function permissionBoundary(boundary: ToolBoundary) {
  return (input: PendingInput) => {
    const details =
      input.details && typeof input.details === 'object' && !Array.isArray(input.details)
        ? input.details
        : {};
    const name =
      typeof details['name'] === 'string'
        ? details['name']
        : typeof details['kind'] === 'string'
          ? details['kind']
          : 'agent_permission';
    return boundary.before(input.requestId, name, details['rawInput'] ?? input.details, {
      source: `agent:${input.source}`,
    });
  };
}
