import { queryOptions } from '@tanstack/react-query';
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
  updates: (api: Api) => setting(['server', 'updates'], () => api.updateSettings()),
  textModel: (api: Api, id: string | undefined) =>
    setting(['conversation', id, 'text-model'], () => api.conversationTextModel(id!)),
};
