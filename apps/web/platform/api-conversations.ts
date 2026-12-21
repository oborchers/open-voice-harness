import { historyApi } from './history-read';
import { readInbox } from './inbox-api';
import type {
  CallStatus,
  ConversationSearchPage,
  ConversationView,
  ConversationUsage,
} from '@ovh/core/contracts';
import { base, failure, folders, jsonResponse } from './api-http';
import type { Api, Json } from './api-types';

export function callControlApi(
  fetch: typeof globalThis.fetch,
  json: Json,
): Pick<Api, 'callStatus' | 'endDisplayedCall'> {
  return {
    callStatus: (signal) =>
      fetch('/v1/call', { credentials: 'same-origin', ...(signal ? { signal } : {}) }).then(
        jsonResponse<CallStatus>,
      ),
    endDisplayedCall: (id) => json(`/v1/call/${encodeURIComponent(id)}/end`, 'POST'),
  };
}

export function conversationReads(
  fetch: typeof globalThis.fetch,
  json: Json,
): Pick<
  Api,
  | 'conversations'
  | 'inbox'
  | 'organizeConversation'
  | 'searchConversations'
  | 'conversationTextModel'
  | 'saveConversationTextModel'
  | 'saveConversationTextEffort'
  | 'conversationUsage'
  | 'downloadAttachment'
> &
  ReturnType<typeof conversationFolderApi> &
  ReturnType<typeof historyApi> {
  return {
    ...conversationFolderApi(json),
    ...historyApi(base, json, fetch, jsonResponse<ConversationView>),
    conversationTextModel: (id) => json(`${base}/${id}/text-model`),
    saveConversationTextModel: (id, model) => json(`${base}/${id}/text-model`, 'PUT', { model }),
    saveConversationTextEffort: (id, reasoningEffort) =>
      json(`${base}/${id}/text-model`, 'PUT', { reasoningEffort }),

    inbox: readInbox(fetch, jsonResponse),
    organizeConversation: (id, change) => json(`${base}/${id}/organization`, 'PATCH', change),
    conversations: (cursor, folderId, archived) => {
      const params = new URLSearchParams();
      if (cursor !== undefined) params.set('cursor', String(cursor));
      if (folderId !== undefined) params.set('folderId', String(folderId));
      if (archived) params.set('archived', 'true');
      return json(params.size ? `${base}?${params}` : base);
    },
    searchConversations: (query, cursor, signal) => {
      const params = new URLSearchParams({ q: query });
      if (cursor) params.set('cursor', cursor);
      return fetch(`${base}/search?${params}`, {
        credentials: 'same-origin',
        ...(signal ? { signal } : {}),
      }).then(jsonResponse<ConversationSearchPage>);
    },
    async downloadAttachment(conversation, id) {
      const path = `${base}/${encodeURIComponent(conversation)}/attachments/${encodeURIComponent(id)}`;
      const response = await fetch(path, { method: 'GET', credentials: 'same-origin' });
      if (!response.ok) throw await failure(response);
      return response.blob();
    },
    conversationUsage: (id, signal) =>
      fetch(`${base}/${encodeURIComponent(id)}/usage`, {
        credentials: 'same-origin',
        ...(signal ? { signal } : {}),
      }).then(jsonResponse<ConversationUsage>),
  };
}

function conversationFolderApi(
  json: Json,
): Pick<
  Api,
  | 'conversationFolders'
  | 'createConversationFolder'
  | 'renameConversationFolder'
  | 'deleteConversationFolder'
  | 'moveConversation'
> {
  return {
    conversationFolders: (cursor) =>
      json(cursor === undefined ? folders : `${folders}?cursor=${cursor}`),
    createConversationFolder: (name) => json(folders, 'POST', { name }),
    renameConversationFolder: (id, name) => json(`${folders}/${id}`, 'PATCH', { name }),
    deleteConversationFolder: (id) => json(`${folders}/${id}`, 'DELETE'),
    moveConversation: (id, folderId) => json(`${base}/${id}/folder`, 'PUT', { folderId }),
  };
}
