import { useMemo } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  Conversation,
  ConversationFolder,
  ConversationOrganization,
} from '@ovh/core/contracts';
import type { Api } from '../platform/api';
import { refresh } from '../platform/server-state';

// Everything here reads what the server holds about conversations. One signal reads it all again.
const root = 'conversations';

/** The recent list, one folder or the archive, in pages. */
export function useConversationList(
  api: Api,
  enabled: boolean,
  folderId?: number,
  archived = false,
) {
  const query = useInfiniteQuery({
    queryKey: [root, 'list', folderId ?? null, archived],
    queryFn: ({ pageParam, signal }) => api.conversations(pageParam, folderId, archived, signal),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (page) => page.nextCursor,
    enabled,
  });
  const items = useMemo(
    () => query.data?.pages.flatMap((page) => page.conversations),
    [query.data],
  );
  return {
    /** `undefined` until the first page arrived. */
    items,
    attachments: query.data?.pages[0]?.attachments,
    more: query.hasNextPage,
    failed: query.isError,
    loadMore: () => {
      // The running read replaces the pages, and with them the next position.
      if (!query.isFetching) void query.fetchNextPage();
    },
    retry: () => void query.refetch(),
  };
}

/**
 * One conversation's title and place, whether a loaded page lists it or not. The only source
 * for the heading of the open conversation.
 */
export function useConversation(
  api: Api,
  id: string | undefined,
  enabled: boolean,
  known?: Conversation,
) {
  return useQuery({
    queryKey: [root, 'item', id],
    queryFn: ({ signal }) => api.conversation(id!, signal),
    enabled: enabled && !!id,
    ...(known ? { placeholderData: known } : {}),
  }).data;
}

async function readFolders(api: Api, signal: AbortSignal): Promise<ConversationFolder[]> {
  const folders: ConversationFolder[] = [];
  let cursor: number | undefined;
  do {
    const page = await api.conversationFolders(cursor, signal);
    folders.push(...page.folders);
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  return folders.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

/** Changes to conversations and folders. Each is confirmed by the server, then read again. */
export function useConversationWrites(api: Api) {
  const client = useQueryClient();
  return useMemo(() => {
    const written = async (write: Promise<unknown>) => {
      await write;
      refresh(client, root);
    };
    return {
      rename: (id: string, title: string) => written(api.rename(id, title)),
      move: (id: string, folderId: number | null) => written(api.moveConversation(id, folderId)),
      organize: (id: string, change: ConversationOrganization) =>
        written(api.organizeConversation(id, change)),
      createFolder: (name: string) => written(api.createConversationFolder(name)),
      renameFolder: (id: number, name: string) => written(api.renameConversationFolder(id, name)),
      removeFolder: (id: number) => written(api.deleteConversationFolder(id)),
    };
  }, [api, client]);
}

export function useConversationFolders(api: Api, enabled: boolean) {
  const query = useQuery({
    queryKey: [root, 'folders'],
    queryFn: ({ signal }) => readFolders(api, signal),
    enabled,
  });
  const writes = useConversationWrites(api);
  return {
    folders: query.data,
    failed: query.isError,
    reload: () => void query.refetch(),
    create: writes.createFolder,
    rename: writes.renameFolder,
    remove: writes.removeFolder,
  };
}

export type FolderCatalog = ReturnType<typeof useConversationFolders>;
