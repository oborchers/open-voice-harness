import { externalEnvelope, parseHooks } from '@ovh/core';
import type { Store } from '@ovh/core';
import type { EffectiveConfig, SessionId, SearchBackend, PreToolInput } from '@ovh/core/contracts';
import { Tools, builtins, resolveSources } from '@ovh/tools';
import type { SourceLayer } from '@ovh/tools';
import { clock, identity, readLayer } from '../platform/runtime';
import { ToolRuntime } from '../platform/tool-runtime';
import { preTool } from '../platform/tool-process';

const searchBackends: ReadonlyMap<string, SearchBackend> = new Map([
  ['openai-hosted', () => [{ type: 'web_search' }]],
  ['disabled', () => []],
]);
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
export function toolServices(
  store: Store,
  sessionId: SessionId,
  loaded: { cwd: string; home: string; config: EffectiveConfig },
  backends: ReadonlyMap<string, SearchBackend> = searchBackends,
) {
  const { config, cwd } = loaded;
  const profile = config.values.profile;
  const layers = hookLayers(loaded);
  const sources = resolveSources(layers, profile);
  const runtime = new ToolRuntime(cwd, profile);
  const tools = new Tools(
    {
      envelope: (input) => externalEnvelope(store, sessionId, input),
      now: () => clock.now(),
      next: () => identity.next('call'),
      event: (type, data) => store.recordEvent(sessionId, type, data),
      before: async (callId, name, input, source) => {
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
    },
    profile.tools?.enabled,
  );
  builtins(tools, profile, (name, input) => runtime.execute(name, input));
  const install = backends.get(profile.tools?.search_backend ?? 'openai-hosted');
  if (!install) throw new Error('Unknown search backend');
  const hostedTools =
    !profile.tools?.enabled || profile.tools.enabled.includes('web_search') ? install(tools) : [];
  return { tools, sources, runtime, hostedTools };
}
