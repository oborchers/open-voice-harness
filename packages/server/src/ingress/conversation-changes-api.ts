import { InputError } from '@ovh/core/contracts';
import type { ConversationId, SessionId } from '@ovh/core/contracts';
import {
  parseConversationFolderMove,
  parseConversationFolderName,
  parseConversationOrganization,
  parseConversationRename,
} from '@ovh/core';
import type { Store } from '@ovh/core';
import { readJson } from './request-json';

/*
 * Writes that change what the conversation and folder lists show. Each tells every browser of the
 * working folder once, in the transaction of the change, and stays silent when nothing changed.
 */

interface Target {
  store: Store;
  folder: string;
  control: { current(): SessionId };
}

export function listsChanged(store: Store, id: SessionId): void {
  store.recordEvent(id, 'conversations.changed', {});
}

export function credentialExpired(): Response {
  return Response.json({ error: 'Credential expired or revoked' }, { status: 401 });
}

export function integer(url: URL, name: string, fallback: number, max: number): number {
  const value = url.searchParams.get(name);
  if (value === null) return fallback;
  return boundedInteger(value, name, max, name === 'cursor' ? 0 : 1);
}

export function boundedInteger(value: string, name: string, max: number, min: number): number {
  const result = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(result) || result > max || result < min)
    throw new InputError(`Invalid ${name}`);
  return result;
}

export async function folderApi(
  { store, folder, control }: Target,
  request: Request,
  url: URL,
  sender: { principal: string; valid: () => boolean },
  key: string | undefined,
): Promise<Response> {
  const id =
    key === undefined ? undefined : boundedInteger(key, 'folder ID', Number.MAX_SAFE_INTEGER, 1);
  const folders = store.conversations.folders;
  const scope = `${sender.principal}:conversation-folders:${folder}:${url.pathname}`;
  const replay = <T>(fingerprint: string, action: () => T) =>
    store.mutate(scope, request.headers.get('idempotency-key') ?? '', fingerprint, action);
  const told = <T>(result: T) => {
    listsChanged(store, control.current());
    return result;
  };
  if (id === undefined && request.method === 'GET')
    return Response.json(
      folders.list(
        folder,
        integer(url, 'cursor', Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER),
        integer(url, 'limit', 50, 100),
      ),
    );
  if (id !== undefined && request.method === 'DELETE')
    return Response.json(replay('DELETE', () => told(folders.remove(folder, id))));
  if (
    (id === undefined && request.method === 'POST') ||
    (id !== undefined && request.method === 'PATCH')
  ) {
    const name = parseConversationFolderName(await readJson(request)).name.trim();
    if (!sender.valid()) return credentialExpired();
    const result =
      id === undefined
        ? replay(`POST:${name}`, () => told(folders.create(folder, name)))
        : store.transaction(() => {
            const prior = folders.get(folder, id);
            const renamed = folders.rename(folder, id, name);
            return prior.name === renamed.name ? renamed : told(renamed);
          });
    return Response.json(result);
  }
  return Response.json({ error: 'Route not found' }, { status: 404 });
}

export async function moveConversation(
  { store, folder }: Target,
  request: Request,
  id: ConversationId,
  allowed: () => boolean,
): Promise<Response> {
  const { folderId } = parseConversationFolderMove(await readJson(request));
  if (!allowed()) return credentialExpired();
  const conversations = store.conversations;
  return Response.json(
    store.transaction(() => {
      const prior = conversations.get(folder, id);
      conversations.folders.move(folder, prior.sessionId, folderId);
      const moved = conversations.get(folder, id);
      if (prior.conversationFolder?.id !== moved.conversationFolder?.id)
        listsChanged(store, moved.sessionId);
      return moved;
    }),
  );
}

export async function renameConversation(
  { store, folder }: Target,
  request: Request,
  id: ConversationId,
  allowed: () => boolean,
): Promise<Response> {
  const { title } = parseConversationRename(await readJson(request));
  if (!allowed()) return credentialExpired();
  const conversation = store.transaction(() => {
    const prior = store.conversations.get(folder, id);
    const result = store.conversations.rename(folder, id, title.trim());
    if (prior.title !== result.title || prior.titleSource !== result.titleSource)
      store.recordEvent(result.sessionId, 'conversation.title', result);
    return result;
  });
  return Response.json(conversation);
}

export async function organizeConversation(
  { store, folder }: Target,
  request: Request,
  id: ConversationId,
  allowed: () => boolean,
): Promise<Response> {
  const change = parseConversationOrganization(await readJson(request));
  if (!allowed()) return credentialExpired();
  return Response.json(
    store.transaction(() => {
      const prior = store.conversations.get(folder, id);
      const result = store.conversations.organize(folder, id, change);
      if (prior.pinned !== result.pinned || prior.archived !== result.archived)
        listsChanged(store, result.sessionId);
      return result;
    }),
  );
}
