import type { McpTools } from '@ovh/tools';
import type { ToolRuntime } from '../platform/tool-runtime';
import type { Store } from '@ovh/core';
import type {
  JsonValue,
  SearchConfig,
  SearchHttp,
  SessionId,
  WebSearchInput,
  RuntimeConfig,
  SlotResolver,
  UserTranscriptProof,
} from '@ovh/core/contracts';
import { searchNeedsKey, searchWeb } from '@ovh/live';
import { searchHttp } from '../platform/web-search';
import type { SecretOptions } from '../platform/secrets';
import { searchSecrets } from './secrets';
import { toolUsage } from './usage';

export function searchHandler(
  config: SearchConfig,
  scope: { store: Store; sessionId: SessionId },
  ports: {
    secret: SlotResolver;
    http?: SearchHttp | undefined;
    mcp: (input: JsonValue, signal: AbortSignal, proof?: UserTranscriptProof) => Promise<JsonValue>;
  },
  timeout: number,
) {
  return async (
    input: JsonValue,
    signal?: AbortSignal,
    proof?: UserTranscriptProof,
  ): Promise<JsonValue> => {
    // Reserve synchronously before the first await, including concurrent task calls.
    scope.store.transaction(() => {
      if (
        config.max_calls_per_session !== undefined &&
        scope.store.eventCount(scope.sessionId, 'search.attempt') >= config.max_calls_per_session
      )
        throw new Error('Session search limit reached');
      scope.store.recordEvent(scope.sessionId, 'search.attempt', { provider: config.provider });
    });
    return searchWeb(
      config,
      input as unknown as WebSearchInput,
      {
        ...ports,
        mcp: (args, abort) => ports.mcp(args, abort, proof),
        ...(searchNeedsKey(config)
          ? { dispatched: () => toolUsage(scope, config.provider, 'web_search') }
          : {}),
      },
      signal
        ? AbortSignal.any([signal, AbortSignal.timeout(timeout)])
        : AbortSignal.timeout(timeout),
    );
  };
}

export function builtinExecutor(context: {
  profile: RuntimeConfig['profile'];
  store: Store;
  sessionId: SessionId;
  home: string;
  ports: { secrets?: Omit<SecretOptions, 'home'>; searchHttp?: SearchHttp };
  mcp: McpTools;
  runtime: ToolRuntime;
}) {
  const { profile, store, sessionId, home, ports, mcp, runtime } = context;
  const search = profile.tools?.search;
  if (profile.tools?.search_backend === 'builtin' && !search)
    throw new Error('Built-in search configuration required');
  const runSearch =
    search &&
    searchHandler(
      search,
      { store, sessionId },
      {
        secret: searchSecrets(profile, { home, ...ports.secrets }).resolve,
        http: ports.searchHttp ?? searchHttp,
        mcp: (input, signal, proof) => {
          if (!search.mcp_server || !search.mcp_tool)
            throw new Error('MCP search server and tool required');
          return mcp.search(search.mcp_server, search.mcp_tool, input, signal, proof);
        },
      },
      profile.tools?.timeout_ms ?? 600000,
    );
  return (name: string, input: JsonValue, signal?: AbortSignal, proof?: UserTranscriptProof) =>
    name === 'web_search' && runSearch
      ? runSearch(input, signal, proof)
      : runtime.execute(name, input, signal);
}
