import { queryOptions, type QueryClient } from '@tanstack/react-query';
import type { Api } from '../platform/api';

/**
 * Every setting read from the server, keyed by what it belongs to: the server, the working
 * folder or one conversation. One signal reads them all again.
 */
function setting<T>(key: (string | undefined)[], read: () => Promise<T>) {
  // Files and other programs change settings without an event. Opening a page therefore reads
  // again, and nothing is kept once no view shows it.
  return queryOptions({
    queryKey: ['settings', ...key],
    queryFn: read,
    refetchOnMount: 'always',
    gcTime: 0,
  });
}

export const settingsQueries = {
  /** The folder's voice settings, with the state of a running call. */
  live: (api: Api) => setting(['folder', 'live'], () => api.liveSettings(false)),
  /** The provider's voices of one language. The server keeps them, so a page reads them once. */
  voices: (api: Api, adapter: string, language: string | undefined) =>
    queryOptions({
      queryKey: ['voices', adapter, language ?? ''],
      queryFn: () => api.liveVoices(adapter, language),
      staleTime: 60_000,
      retry: false,
    }),
  earcons: (api: Api) => setting(['folder', 'earcons'], () => api.earconSettings()),
  callLimits: (api: Api) => setting(['folder', 'call-limits'], () => api.callLimits()),
  approvalMode: (api: Api) => setting(['folder', 'approval-mode'], () => api.approvalMode()),
  capabilities: (api: Api) => setting(['folder', 'capabilities'], () => api.capabilities()),
  effective: (api: Api) => setting(['folder', 'effective'], () => api.effectiveConfig()),
  instructions: (api: Api) => setting(['folder', 'instructions'], () => api.instructions()),
  skills: (api: Api) => setting(['folder', 'skills'], () => api.skillSettings()),
  mcp: (api: Api) => setting(['folder', 'mcp'], () => api.mcpSettings()),
  clientAccess: (api: Api) => setting(['server', 'client-access'], () => api.clientAccess()),
  secrets: (api: Api) => setting(['server', 'secrets'], () => api.secrets()),
  canvasPreview: (api: Api) => setting(['server', 'canvas-preview'], () => api.canvasPreview()),
  updates: (api: Api) => setting(['server', 'updates'], () => api.updateSettings()),
  updateNotice: (api: Api) => setting(['server', 'update-notice'], () => api.updateNotice()),
  agentModels: (api: Api) => setting(['folder', 'agent-models'], () => api.agentModels()),
  /**
   * Reading options starts the agent, so this runs only while its page is open: never again on
   * focus, on reconnect or when a saved setting changes elsewhere.
   */
  agentOptions: (api: Api, agent: string, model: string | undefined) =>
    queryOptions({
      queryKey: ['agent-options', agent, model ?? ''],
      queryFn: ({ signal }) => api.agentOptions({ agent, ...(model ? { model } : {}) }, signal),
      gcTime: 0,
      staleTime: Infinity,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    }),
  textModel: (api: Api, id: string | undefined) =>
    setting(['conversation', id, 'text-model'], () => api.conversationTextModel(id!)),
  /**
   * The same answer, kept apart: the start page reads it for the selected conversation, which
   * may be the new one before its pending choice is saved.
   */
  textFiles: (api: Api, id: string | undefined) =>
    setting(['conversation', id, 'text-files'], () => api.conversationTextModel(id!)),
};

/**
 * Shows what the server answered to a write. A read that overlapped the write may be newer
 * or older than that answer, so the server is asked once more.
 */
export async function saveSetting<T>(
  client: QueryClient,
  { queryKey }: { queryKey: readonly unknown[] },
  write: () => Promise<T>,
): Promise<void> {
  const reads = () => client.getQueryState(queryKey)?.dataUpdateCount;
  const before = reads();
  const next = await write();
  const overlapped =
    reads() !== before || client.getQueryState(queryKey)?.fetchStatus === 'fetching';
  await client.cancelQueries({ queryKey });
  client.setQueryData(queryKey, next);
  if (overlapped) void client.invalidateQueries({ queryKey });
}
