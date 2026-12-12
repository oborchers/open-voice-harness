import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { endNotice, inCall } from '../state/call';
import { taskBoard } from '../state/tasks';
import { threadItems } from '../state/thread';
import type { Conversation } from '@ovh/core/contracts';
import type { Deletion } from './delete-dialog';
import { displayTitle, emptyTitle } from './title';
import { useCall, useConversations, useHistory, useSession } from './hooks';
import type { Ports } from './hooks';

/** The conversation currently shown, the call, and the actions connecting them. */
export function useWorkspace(ports: Ports) {
  const { state, call } = useCall(ports);
  const [generation, setGeneration] = useState(0);
  const shown = useRef<string>(undefined);
  const refresh = useCallback(() => setGeneration((value) => value + 1), []);
  const switched = useCallback(
    (id: string) => {
      if (id !== shown.current) refresh();
    },
    [refresh],
  );
  const { session, notice } = useSession(ports, generation, switched);
  useEffect(() => {
    shown.current = session.sessionId;
  }, [session.sessionId]);
  const [viewed, setViewed] = useState<string>();
  const spoken = Object.values(session.entries).some((entry) => entry.role === 'user');
  const calling = inCall(state.phase);
  const revision = `${session.sessionId} ${calling} ${spoken} ${generation}`;
  const conversations = useConversations(ports, revision);
  const history = useHistory(ports, viewed, `${session.sessionId} ${session.snapshots}`);
  useEffect(() => {
    if (state.status === 'conversation_changed') refresh();
  }, [state.status, refresh]);
  const actions = conversationActions({
    ports,
    call,
    page: conversations.page,
    viewed,
    setViewed,
    refresh,
  });
  const items = useMemo(
    () => (viewed ? threadItems(history?.entries ?? [], session.entries, viewed) : []),
    [viewed, history, session.entries],
  );
  const board = useMemo(
    () => taskBoard(session.tasks, session.requests),
    [session.tasks, session.requests],
  );
  const listed = conversations.page?.conversations.find((entry) => entry.id === viewed);
  return {
    state,
    call,
    calling,
    viewed,
    live: session.conversationId,
    folder: session.folder,
    autoApprove: session.approvalMode === 'auto',
    notice: notice ?? endNotice(state),
    title: viewed ? displayTitle(listed?.title ?? history?.conversation?.title ?? emptyTitle) : '',
    loading: !!viewed && !history,
    historyFailed: history?.failed ?? false,
    items,
    board,
    conversations,
    ...actions,
  };
}
export type Workspace = ReturnType<typeof useWorkspace>;

function conversationActions({
  ports,
  call,
  page,
  viewed,
  setViewed,
  refresh,
}: {
  ports: Ports;
  call: ReturnType<typeof useCall>['call'];
  page: ReturnType<typeof useConversations>['page'];
  viewed: string | undefined;
  setViewed: (id: string | undefined) => void;
  refresh: () => void;
}) {
  const [deletion, setDeletion] = useState<Deletion>();
  const { api } = ports;
  return {
    deletion,
    open: (id: string) => setViewed(id),
    home: () => setViewed(undefined),
    /** An untouched selected conversation is reused instead of piling up empty ones. */
    start: () =>
      call.start(async (current) => {
        const unused = page?.conversations.find(
          (entry) => entry.id === page.selectedId && entry.title === emptyTitle,
        );
        const selection = unused ? await api.resume(unused.id) : await api.create();
        if (current()) setViewed(selection.conversation.id);
        refresh();
      }),
    resume: (id: string) =>
      call.start(async () => {
        await api.resume(id);
        refresh();
      }),
    askDelete: (conversation: Conversation) => setDeletion({ conversation }),
    cancelDelete: () => setDeletion(undefined),
    remove: (conversation: Conversation) => {
      api.remove(conversation.id).then(
        ({ busy }) => {
          if (busy) return setDeletion({ conversation, busy });
          setDeletion(undefined);
          if (viewed === conversation.id) setViewed(undefined);
          refresh();
        },
        () => setDeletion({ conversation, failed: true }),
      );
    },
  };
}
