import {
  instructionReader,
  instructionSources,
  registerInstructionReader,
} from './live-instructions';
import { searchBackends } from '@ovh/live';
import { externalEnvelope, taskToolResults, parseHooks, EffectGate } from '@ovh/core';
import type { Store } from '@ovh/core';
import type {
  EffectiveConfig,
  ForwardedAttachment,
  SessionId,
  JsonValue,
  SearchBackend,
  SearchHttp,
  PreToolInput,
  ToolBoundary,
  ResolvedSources,
  SkillSettingsInput,
  PendingInput,
  Clock,
  Scheduler,
} from '@ovh/core/contracts';
import {
  Tools,
  builtins,
  skillTools,
  McpTools,
  registerTaskResult,
  sourcePrompt,
} from '@ovh/tools';
import type { SourceLayer } from '@ovh/tools';
import { clock, identity, readLayer } from '../platform/runtime';
import { ToolRuntime } from '../platform/tool-runtime';
import { loadSources, selectedRuleFiles, withRules, workspaceRules } from './sources';
import { withSkills, workspaceSkills } from './skill-settings';
import { sourceFile, selectedSkillPath } from '../platform/source-files';
import { skillExecutionContext } from '../platform/source-loader';
import { mcpRuntime } from '../platform/mcp-runtime';
import { builtinExecutor } from './search';
import type { SecretOptions } from '../platform/secrets';
import { preTool } from '../platform/tool-process';
import { installHttp } from './http';
import { builtinApproval } from './builtin-approval';
import { scheduler } from '../platform/provider';
import { RemoteMcpTasks } from './remote-mcp-tasks';
import type { McpConnections } from './mcp-connections';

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
function createGate(options: ConstructorParameters<typeof EffectGate>[0], mcp: McpTools) {
  return new EffectGate({
    ...options,
    toolSource: (name) => mcp.source(name),
    toolDisplayName: (name) => mcp.displayName(name),
  });
}
function mcpReload(
  mcp: McpTools,
  boundary: ToolBoundary,
  approval: ReturnType<typeof builtinApproval>,
  enabled: string[] | undefined,
) {
  return async (name: string, signal: AbortSignal) => {
    if (!mcp.taskClient(name)) return;
    const tool = 'mcp_discover';
    if (enabled && !enabled.includes(tool)) return { status: 'denied' as const };
    if (approval.required(tool)) return { status: 'denied' as const };
    const decision = await boundary.before(
      boundary.next(),
      tool,
      { server: name, cursor: null },
      { source: 'mcp:catalog' },
      signal,
    );
    if (!decision.allowed) return { status: 'denied' as const };
    signal.throwIfAborted();
    return mcp.reload(name, signal);
  };
}
function withFolderPreview(enabled: string[] | undefined): string[] | undefined {
  return enabled?.includes('agent_submit') ? [...enabled, 'agent_working_folder'] : enabled;
}

export interface RemoteTaskTiming {
  clock: Clock;
  scheduler: Scheduler;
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
  const local = loadSources(
    loaded,
    hookLayers(loaded),
    rules.current(),
    skills.current(),
    connections?.sources(loaded),
  );
  const { sources } = local;
  const diagnostic = (message: string) =>
    store.recordEvent(sessionId, 'sources.diagnostic', { message });
  sources.diagnostics?.forEach(diagnostic);
  const runtime = new ToolRuntime(cwd, profile);
  const boundary = toolBoundary(store, sessionId, runtime, sources, cwd);
  const approval = builtinApproval({ store, sessionId, loaded });
  const tools = new Tools(boundary, withFolderPreview(profile.tools?.enabled));
  const mcpServices = diagnosedMcp(loaded, sources, store, sessionId, ports);
  const { mcp, closeMcp, remoteTasks } = mcpServices;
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
  installSourceTools(tools, store, sessionId, ruleState.skillCatalog);
  const hostedTools = searchCatalog(profile, tools, backends);
  return {
    reloadMcpTools: mcpReload(mcp, boundary, approval, profile.tools?.enabled),
    envelope: (text: string) => contextEnvelope(boundary, text),
    tools,
    beforePermission: permissionBoundary(boundary),
    beforeAgentOperation: (name: string, input: JsonValue) =>
      boundary.before(boundary.next(), name, input, { source: `agent-job:${name}` }),
    httpBridge: http.bridge,
    approval,
    createGate: (attachments?: () => ForwardedAttachment[]) =>
      createGate(
        {
          store,
          sessionId,
          identity,
          executor: tools,
          boundary,
          approval,
          ...(attachments ? { attachments } : {}),
        },
        mcp,
      ),
    bind(effectGate: EffectGate) {
      gate = effectGate;
      return bindTools(tools, gate, () => {
        stopWatching?.();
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
    voiceTools: { definitions: () => tools.definitions(), hostedTools, ...ruleState.voice },
  };
}

function installMcpTools(
  mcp: McpTools,
  tools: Tools,
  gate: () => EffectGate,
  {
    sources,
    loaded,
    connections,
  }: {
    sources: ResolvedSources;
    loaded: Parameters<typeof workspaceSkills>[0];
    connections: McpConnections | undefined;
  },
) {
  let installed = false;
  function install() {
    if (installed || !sources.mcpServers.length) return;
    mcp.install(
      tools,
      { invoke: (...args) => gate().invoke(...args) },
      {
        invoke: (name, input, _id, _background, signal) => gate().invokeModel(name, input, signal),
      },
    );
    installed = true;
  }
  if (!connections) {
    install();
    return;
  }
  const sync = () => {
    const { servers } = connections.sources(loaded);
    mcp.syncSources(servers, connections.enabled);
    for (const { name } of sources.mcpServers) delete sources.origins[`mcpServers.${name}`];
    sources.mcpServers.splice(
      0,
      sources.mcpServers.length,
      ...servers.filter(({ name }) => connections.enabled(name)),
    );
    for (const { name, source } of sources.mcpServers)
      sources.origins[`mcpServers.${name}`] = source;
    install();
  };
  sync();
  return connections.watch(sync);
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

function sourceTools(
  tools: Tools,
  {
    rules,
    skills,
  }: {
    rules: ReturnType<typeof workspaceRules>;
    skills: ReturnType<typeof workspaceSkills>;
  },
  catalog: ResolvedSources,
  { projectTrusted, values: { profile } }: EffectiveConfig,
  diagnostic: (message: string) => void,
) {
  const execution = skillExecutionContext<ReturnType<typeof skills.current>>();
  let pinnedRules = rules.current();
  let pinnedSkills: ReturnType<typeof skills.current> | undefined;
  let parts = instructionSources(withRules(withSkills(catalog, skills.current()), pinnedRules));
  const sources = () =>
    withRules(withSkills(catalog, execution.current() ?? skills.current()), rules.current());
  registerInstructionReader(tools, parts, profile);
  return {
    sources,
    captureContext: () => execution.capture(skills.current()),
    skillCatalog: () => (execution.current() ?? pinnedSkills ?? skills.current()).catalog,
    prompt: () => sourcePrompt(sources()),
    files: () => [...selectedRuleFiles(rules.current().snapshot), ...skills.current().files],
    settings(active: boolean, reload: boolean) {
      if (reload) rules.reload().diagnostics.forEach(diagnostic);
      return {
        active: active ? pinnedRules.snapshot : null,
        next: rules.current().snapshot,
        projectTrusted,
        skills: skills.current().files,
      };
    },
    skillSettings(this: void, action: 'get' | 'reload' | SkillSettingsInput) {
      const current =
        action === 'get'
          ? skills.current()
          : skills.reload(action === 'reload' ? undefined : action);
      if (action !== 'get') current.diagnostics.forEach(diagnostic);
      return {
        active: pinnedSkills?.snapshot ?? null,
        next: current.snapshot,
        projectTrusted,
        selection: current.selection,
        global: current.global,
        folder: current.folder,
        project: current.project,
      };
    },
    voice: {
      instructions: () => parts,
      startCall() {
        pinnedRules = rules.current();
        pinnedSkills = skills.current();
        parts = instructionSources(withRules(withSkills(catalog, pinnedSkills), pinnedRules));
        tools.removeTool(instructionReader, `tool:${instructionReader}`);
        registerInstructionReader(tools, parts, profile);
      },
      finishCall() {
        pinnedSkills = undefined;
      },
    },
  };
}

function diagnosedMcp(
  loaded: { cwd: string; home: string },
  sources: ResolvedSources,
  store: Store,
  sessionId: SessionId,
  {
    remoteTaskTiming = { clock, scheduler },
    mcpConnections,
  }: {
    remoteTaskTiming?: RemoteTaskTiming;
    mcpConnections?: McpConnections;
  },
) {
  let closed = false;
  const remoteTasks = new RemoteMcpTasks({
    store,
    sessionId,
    ...remoteTaskTiming,
    client: (name) => mcp.taskClient(name, mcpConnections?.loaded(name)),
  });
  const mcp: McpTools = new McpTools(
    sources,
    {
      ...mcpRuntime(loaded.cwd, `${loaded.home}/state`, (source, text) => {
        if (!closed) store.diagnostic(sessionId, 'mcp.stderr', { source }, 'stderr', text);
      }),
      observe: (event) => {
        if (!closed) store.recordEvent(sessionId, 'mcp.observation', event);
      },
      recordTranscriptProof: (proof) => store.remoteMcp.recordProof(proof),
    },
    remoteTasks,
  );
  return {
    mcp,
    remoteTasks,
    closeMcp(this: void) {
      remoteTasks.close();
      mcp.close();
      closed = true;
    },
  };
}

function installSourceTools(
  tools: Tools,
  store: Store,
  sessionId: SessionId,
  sources: Parameters<typeof skillTools>[1],
) {
  registerTaskResult(tools, (taskId) => taskToolResults(store, sessionId, taskId));
  skillTools(tools, sources, {
    load: (skill, resource) => {
      const path = selectedSkillPath(skill.path, resource);
      return Promise.resolve({
        path,
        ...sourceFile(path),
        trusted: resource === null && skill.trusted === true,
      });
    },
  });
}

function searchCatalog(
  profile: EffectiveConfig['values']['profile'],
  tools: Tools,
  backends: ReadonlyMap<string, SearchBackend>,
) {
  if (!profile.tools?.search_backend) return [];
  const install = backends.get(profile.tools.search_backend);
  if (!install) throw new Error('Unknown search backend');
  return !profile.tools?.enabled || profile.tools.enabled.includes('web_search')
    ? install(tools)
    : [];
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
