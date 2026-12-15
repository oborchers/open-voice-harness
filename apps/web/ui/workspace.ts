import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { endNotice, inCall } from '../state/call';
import { conversationFilename, conversationMarkdown } from '../state/conversation-markdown';
import type { Phase } from '../state/call';
import { recordedActivity } from '../state/recorded-activity';
import { taskBoard, type Board } from '../state/tasks';
import { threadItems, type ThreadItem } from '../state/thread';
import type { Conversation, TypedMessage, TypedMessageInput } from '@ovh/core/contracts';
import { transcriptTitle } from '@ovh/core/contracts';
import type { Deletion } from './delete-dialog';
import { displayTitle, emptyTitle } from './title';
import { useCall, useConversations, useHistory, useSession } from './hooks';
import type { History, Ports } from './hooks';
import { ApiError } from '../platform/api';
import { useTypedStatus } from './use-typed-status';
import type { Deliver } from './use-draft';

/** The conversation currently shown, the call, and the actions connecting them. */
export function useWorkspace(ports: Ports) {
  const { state, call } = useCall(ports);
  const [generation, setGeneration] = useState(0);
  const [sentCount, setSentCount] = useState(0);
  const refresh = useCallback(() => setGeneration((value) => value + 1), []);
  const { session, notice, callRevision, signInRequired } = useSession(ports, generation, refresh);
  const [viewed, setViewed] = useState<string>();
  const spoken = Object.values(session.entries).some((entry) => entry.role === 'user');
  const calling = inCall(state.phase);
  const revision = `${session.sessionId} ${calling} ${spoken} ${generation} ${sentCount}`;
  const conversations = useConversations(ports, revision);
  const history = useHistory(ports, viewed, `${session.sessionId} ${session.snapshots}`);
  useEffect(() => {
    if (state.status === 'conversation_changed') refresh();
  }, [state.status, refresh]);
  const actions = conversationActions({
    ports,
    call,
    page: conversations.page,
    phase: state.phase,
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
    onSent: () => setSentCount((count) => count + 1),
  });
  const muted = state.muted === true;
  const typed = useTypedStatus(ports, history, session.typed);
  const items = useMemo(
    () => (viewed ? threadItems(history?.entries ?? [], session.entries, viewed, typed) : []),
    [viewed, history, session.entries, typed],
  );
  const board = useMemo(
    () => taskBoard(session.tasks, session.requests, session.activeVoiceTools),
    [session.tasks, session.requests, session.activeVoiceTools],
  );
  const { title, page } = visibleConversation(viewed, conversations.page, history, items);
  const selected = session.conversationId;
  const currentTyped = activeTypedMessage(typed, viewed);
  return {
    state,
    call,
    calling,
    signInRequired,
    callStatusRevision: `${callRevision}:${session.snapshots}:${spoken}`,
    viewed,
    live: selected,
    folder: session.folder,
    autoApprove: session.approvalMode === 'auto',
    notice: notice ?? endNotice(state),
    title,
    loading: !!viewed && !history,
    historyFailed: history?.failed ?? false,
    items,
    ...activityView(board, viewed, selected, page),
    recorded: useMemo(() => recordedActivity(items), [items]),
    conversations: { ...conversations, page },
    deliver,
    sentCount,
    working: currentTyped !== undefined,
    currentTyped,
    muted,
    toggleMute: () => call.mute(!muted),
    download: (id: string) => downloadConversation(ports, id),
    ...actions,
  };
}
export type Workspace = ReturnType<typeof useWorkspace>;

async function downloadConversation({ api, env }: Ports, id: string): Promise<void> {
  const { conversation, entries } = await api.view(id, { includeAttachmentStatus: true });
  if (conversation.id !== id || entries.some((entry) => entry.conversationId !== id))
    throw new Error('Unexpected conversation in export');
  const file = new Blob([conversationMarkdown(conversation, entries)], {
    type: 'text/markdown;charset=utf-8',
  });
  env.download(file, conversationFilename(conversation));
}

type Page = ReturnType<typeof useConversations>['page'];
const noActivity = taskBoard({}, {});

function activityView(
  board: Board,
  viewed: string | undefined,
  selected: string | undefined,
  page: Page,
) {
  const viewedSelected = !!viewed && viewed === selected;
  const other =
    !viewedSelected && selected && board.summary ? otherActivity(board, selected, page) : undefined;
  return {
    viewedSelected,
    selectedBoard: board,
    board: viewedSelected ? board : noActivity,
    activityElsewhere: other,
  };
}

function otherActivity(board: Board, id: string, page: Page) {
  const owner = page?.conversations.find((entry) => entry.id === id);
  const title = owner ? displayTitle(owner.title) : undefined;
  const waiting = board.waiting > 0;
  const label = `${waiting ? 'Waiting' : 'Work in progress'} in selected conversation${title ? `: ${title}` : ''}`;
  return { id, title, summary: board.summary, label, waiting };
}

function activeTypedMessage(typed: Record<string, TypedMessage>, viewed: string | undefined) {
  const pending = Object.values(typed).filter(
    (message) => message.conversationId === viewed && ['queued', 'running'].includes(message.state),
  );
  return pending.find(({ state }) => state === 'running') ?? pending[0];
}

function visibleConversation(
  viewed: string | undefined,
  page: Page,
  history: History | undefined,
  items: ThreadItem[],
): { title: string; page: Page } {
  if (!viewed) return { title: '', page };
  const opening = items.find((item) => item.role === 'user' && item.text.trim());
  if (history && !history.failed && opening?.fresh) {
    const title = transcriptTitle(opening.text);
    if (!page) return { title: displayTitle(title), page };
    const conversations = page.conversations.map((entry) =>
      entry.id === viewed ? { ...entry, title } : entry,
    );
    return { title: displayTitle(title), page: { ...page, conversations } };
  }
  const listed = page?.conversations.find((entry) => entry.id === viewed);
  return { title: displayTitle(listed?.title ?? history?.conversation?.title ?? emptyTitle), page };
}

/** An untouched selected conversation is reused instead of piling up empty ones. */
async function freshConversation(api: Ports['api'], page: Page) {
  const unused = page?.conversations.find(
    (entry) => entry.id === page.selectedId && entry.title === emptyTitle,
  );
  const selection = unused ? await api.resume(unused.id) : await api.create();
  return selection.conversation.id;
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
  onSent,
}: {
  ports: Ports;
  page: Page;
  viewed: string | undefined;
  selected: string | undefined;
  calling: boolean;
  setViewed: (id: string) => void;
  refresh: () => void;
  onSent: () => void;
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
    // Keep reading the stream that will deliver this message and its reply.
    if (id !== selected) refresh();
    onSent();
  };
}

function conversationActions({
  ports,
  call,
  page,
  phase,
  viewed,
  setViewed,
  refresh,
}: {
  ports: Ports;
  call: ReturnType<typeof useCall>['call'];
  page: Page;
  phase: Phase;
  viewed: string | undefined;
  setViewed: (id: string | undefined) => void;
  refresh: () => void;
}) {
  const [deletion, setDeletion] = useState<Deletion>();
  const [pendingStart, setPendingStart] = useState<string>();
  useEffect(() => {
    if (!pendingStart) return;
    if (phase === 'active' && !viewed) setViewed(pendingStart);
    if (phase === 'idle' || phase === 'active') setPendingStart(undefined);
  }, [pendingStart, phase, setViewed, viewed]);
  const { api } = ports;
  return {
    deletion,
    awaitingCall: pendingStart !== undefined,
    open: (id: string) => setViewed(id),
    home: () => setViewed(undefined),
    start: () =>
      call.start(async (current) => {
        const id = await freshConversation(api, page);
        if (current()) setPendingStart(id);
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
