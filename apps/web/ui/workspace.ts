import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { endNotice, inCall } from '../state/call';
import { taskBoard } from '../state/tasks';
import { threadItems } from '../state/thread';
import type { Conversation, TypedMessageInput } from '@ovh/core/contracts';
import type { Deletion } from './delete-dialog';
import { displayTitle, emptyTitle } from './title';
import { useCall, useConversations, useHistory, useSession } from './hooks';
import type { Ports } from './hooks';
import { ApiError } from '../platform/api';
import { useTypedStatus } from './use-typed-status';
import type { Deliver } from './use-draft';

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
  const deliver = useDelivery({
    ports,
    page: conversations.page,
    viewed,
    selected: session.conversationId,
    calling,
    setViewed,
    refresh,
  });
  const microphone = useMute(call, calling);
  const typed = useTypedStatus(ports, history, session.typed);
  const items = useMemo(
    () => (viewed ? threadItems(history?.entries ?? [], session.entries, viewed, typed) : []),
    [viewed, history, session.entries, typed],
  );
  const board = useMemo(
    () => taskBoard(session.tasks, session.requests),
    [session.tasks, session.requests],
  );
  const listed = conversations.page?.conversations.find((entry) => entry.id === viewed);
  const pending = Object.values(typed).filter(
    (message) => message.conversationId === viewed && ['queued', 'running'].includes(message.state),
  );
  const currentTyped = pending.find(({ state }) => state === 'running') ?? pending[0];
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
    deliver,
    working: currentTyped !== undefined,
    currentTyped,
    ...microphone,
    ...actions,
  };
}
export type Workspace = ReturnType<typeof useWorkspace>;

type Page = ReturnType<typeof useConversations>['page'];

/** An untouched selected conversation is reused instead of piling up empty ones. */
async function freshConversation(api: Ports['api'], page: Page) {
  const unused = page?.conversations.find(
    (entry) => entry.id === page.selectedId && entry.title === emptyTitle,
  );
  const selection = unused ? await api.resume(unused.id) : await api.create();
  return selection.conversation.id;
}

function useMute(call: ReturnType<typeof useCall>['call'], calling: boolean) {
  const [muted, setMuted] = useState(false);
  // Every call starts with an open microphone.
  if (muted && !calling) setMuted(false);
  return {
    muted: muted && calling,
    toggleMute: () => {
      call.mute(!muted);
      setMuted(!muted);
    },
  };
}

/** Uploads the files, then posts the message into the conversation that is shown. */
function useDelivery({
  ports: { api },
  page,
  viewed,
  selected,
  calling,
  setViewed,
  refresh,
}: {
  ports: Ports;
  page: Page;
  viewed: string | undefined;
  selected: string | undefined;
  calling: boolean;
  setViewed: (id: string) => void;
  refresh: () => void;
}): Deliver {
  // Kept until a send succeeds: the server recognises a retry only in the same conversation.
  const started = useRef<string>(undefined);
  const post = async (id: string, { text, files, key }: Parameters<Deliver>[0]) => {
    const attachments = [];
    for (const file of files) attachments.push(await api.upload(id, file, file.key));
    const uploaded = attachments as NonNullable<TypedMessageInput['attachments']>;
    await api.send(id, { text, ...(uploaded.length ? { attachments: uploaded } : {}) }, key);
  };
  return async (content) => {
    if (!viewed && calling) throw new Error('A call is running.');
    const known = viewed ?? started.current;
    const id = known ?? (started.current = await freshConversation(api, page));
    // Live updates follow the selected conversation; selecting opens no audio.
    // One that was just created is selected already.
    if (known && !calling && known !== selected) await api.resume(known);
    try {
      await post(id, content);
    } catch (error) {
      // A refusal means nothing was accepted there, so the next try may start over.
      if (error instanceof ApiError && error.status < 500) started.current = undefined;
      throw error;
    }
    started.current = undefined;
    setViewed(id);
    refresh();
  };
}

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
  page: Page;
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
    start: () =>
      call.start(async (current) => {
        const id = await freshConversation(api, page);
        if (current()) setViewed(id);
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
