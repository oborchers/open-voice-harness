import { historyApi } from './history-read';
import { readInbox } from './inbox-api';
import type {
  CallStatus,
  ConversationArtifacts,
  ConversationSearchPage,
  ConversationView,
  ConversationUsage,
  RemoteTaskList,
} from '@ovh/core/contracts';
import { base, failure, folders, jsonResponse } from './api-http';
import type { Api, Json } from './api-types';

/** A read that stops with its signal. */
function reader(fetch: typeof globalThis.fetch) {
  return <T>(path: string, signal?: AbortSignal): Promise<T> =>
    fetch(path, { credentials: 'same-origin', ...(signal ? { signal } : {}) }).then(
      jsonResponse<T>,
    );
}

export function callControlApi(
  fetch: typeof globalThis.fetch,
  json: Json,
): Pick<Api, 'callStatus' | 'endDisplayedCall'> {
  const read = reader(fetch);
  return {
    callStatus: (signal) => read<CallStatus>('/v1/call', signal),
    endDisplayedCall: (id) => json(`/v1/call/${encodeURIComponent(id)}/end`, 'POST'),
  };
}

/** The set flags as query parameters. */
function withFlags(path: string, flags: Record<string, boolean | undefined>): string {
  const set = Object.keys(flags).filter((name) => flags[name]);
  return set.length ? `${path}?${set.map((name) => `${name}=true`).join('&')}` : path;
}

export function conversationSelectionApi(json: Json): Pick<Api, 'create' | 'resume'> {
  return {
    create: (reuseEmpty, unlessCallRunning) =>
      json(withFlags(base, { reuseEmpty, unlessCallRunning }), 'POST'),
    resume: (id, unlessCallRunning) =>
      json(withFlags(`${base}/${id}/resume`, { unlessCallRunning }), 'POST'),
  };
}

export function conversationReads(
  fetch: typeof globalThis.fetch,
  json: Json,
): Pick<
  Api,
  | 'conversations'
  | 'conversation'
  | 'inbox'
  | 'organizeConversation'
  | 'searchConversations'
  | 'conversationTextModel'
  | 'saveConversationTextModel'
  | 'saveConversationTextEffort'
  | 'conversationUsage'
  | 'remoteTasks'
  | 'endRemoteTask'
  | 'conversationArtifacts'
  | 'artifact'
  | 'newArtifact'
  | 'deleteArtifact'
  | 'downloadAttachment'
> &
  ReturnType<typeof conversationFolderApi> &
  ReturnType<typeof historyApi> {
  const read = reader(fetch);
  return {
    artifact: (id, input) => json(`/v1/artifacts/${id}`, 'POST', input),
    newArtifact: (input) => json('/v1/artifacts/new', 'POST', input),
    deleteArtifact: (id) => json(`/v1/artifacts/${id}`, 'DELETE'),
    ...conversationFolderApi(json, read),
    conversation: (id, signal) =>
      read<ConversationView>(`${base}/${encodeURIComponent(id)}?limit=1&latest=true`, signal).then(
        (view) => view.conversation,
      ),
    ...historyApi(base, json, fetch, jsonResponse<ConversationView>),
    conversationTextModel: (id) => json(`${base}/${id}/text-model`),
    saveConversationTextModel: (id, model) => json(`${base}/${id}/text-model`, 'PUT', { model }),
    saveConversationTextEffort: (id, reasoningEffort) =>
      json(`${base}/${id}/text-model`, 'PUT', { reasoningEffort }),

    inbox: readInbox(fetch, jsonResponse),
    organizeConversation: (id, change) => json(`${base}/${id}/organization`, 'PATCH', change),
    conversations: (cursor, folderId, archived, signal) => {
      const params = new URLSearchParams();
      if (cursor !== undefined) params.set('cursor', String(cursor));
      if (folderId !== undefined) params.set('folderId', String(folderId));
      if (archived) params.set('archived', 'true');
      return read(params.size ? `${base}?${params}` : base, signal);
    },
    searchConversations: (query, cursor, signal) => {
      const params = new URLSearchParams({ q: query });
      if (cursor) params.set('cursor', cursor);
      return read<ConversationSearchPage>(`${base}/search?${params}`, signal);
    },
    async downloadAttachment(conversation, id) {
      const path = `${base}/${encodeURIComponent(conversation)}/attachments/${encodeURIComponent(id)}`;
      const response = await fetch(path, { method: 'GET', credentials: 'same-origin' });
      if (!response.ok) throw await failure(response);
      return response.blob();
    },
    conversationArtifacts: (id, signal) =>
      read<ConversationArtifacts>(`${base}/${encodeURIComponent(id)}/artifacts`, signal),
    conversationUsage: (id, signal) =>
      read<ConversationUsage>(`${base}/${encodeURIComponent(id)}/usage`, signal),
    remoteTasks: (id, signal) =>
      read<RemoteTaskList>(`${base}/${encodeURIComponent(id)}/remote-tasks`, signal),
    endRemoteTask: (id, call) =>
      json(
        `${base}/${encodeURIComponent(id)}/remote-tasks/${encodeURIComponent(call)}/cancel`,
        'POST',
      ),
  };
}

function conversationFolderApi(
  json: Json,
  read: ReturnType<typeof reader>,
): Pick<
  Api,
  | 'conversationFolders'
  | 'createConversationFolder'
  | 'renameConversationFolder'
  | 'deleteConversationFolder'
  | 'moveConversation'
> {
  return {
    conversationFolders: (cursor, signal) =>
      read(cursor === undefined ? folders : `${folders}?cursor=${cursor}`, signal),
    createConversationFolder: (name) => json(folders, 'POST', { name }),
    renameConversationFolder: (id, name) => json(`${folders}/${id}`, 'PATCH', { name }),
    deleteConversationFolder: (id) => json(`${folders}/${id}`, 'DELETE'),
    moveConversation: (id, folderId) => json(`${base}/${id}/folder`, 'PUT', { folderId }),
  };
}
