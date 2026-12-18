import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { endNotice, inCall } from '../state/call';
import { conversationFilename, conversationMarkdown } from '../state/conversation-markdown';
import type { Phase } from '../state/call';
import { recordedActivity } from '../state/recorded-activity';
import type { SessionState } from '../state/session';
import { taskBoard, type Board } from '../state/tasks';
import { threadItems, type ThreadItem } from '../state/thread';
import type {
  Conversation,
  ConversationSearchHit,
  InboxItem,
  TypedMessage,
  TypedMessageInput,
} from '@ovh/core/contracts';
import { transcriptItemId, transcriptTitle } from '@ovh/core/contracts';
import type { Deletion } from './delete-dialog';
import { displayTitle, emptyTitle } from './title';
import { useCall, useConversations, useHistory, useSession } from './hooks';
import { useConversationRoute } from './conversation-route';
import { conversationPath } from '../platform/paths';
import type { History, HistoryTarget, Ports } from './hooks';
import { ApiError } from '../platform/api';
import { useConversationTextChoice } from './conversation-text-choice';
import { useTypedStatus } from './use-typed-status';
import type { Deliver } from './use-draft';
import { draftStore } from '../platform/draft-store';

/** The conversation currently shown, the call, and the actions connecting them. */
export function useWorkspace(ports: Ports) {
  const { state, call } = useCall(ports);
  const [generation, setGeneration] = useState(0);
  const [sentCount, setSentCount] = useState(0);
  const refresh = useCallback(() => setGeneration((value) => value + 1), []);
  const { titles, titled, titleOf, rename } = useTitles(ports.api);
  const { session, notice, callRevision, inboxRevision, signInRequired } = useSession(
    ports,
    generation,
    refresh,
    titled,
  );
  const spoken = Object.values(session.entries).some((entry) => entry.role === 'user');
  const calling = inCall(state.phase);
  const revision = `${session.sessionId} ${calling} ${spoken} ${generation} ${sentCount}`;
  const conversations = useConversations(ports, revision);
  const { history, view, ...location } = useViewedHistory(ports, session);
  const { viewed } = location;
  const textChoice = useConversationTextChoice(ports.api, viewed);
  useEffect(() => {
    if (state.status === 'conversation_changed') refresh();
  }, [state.status, refresh]);
  const actions = conversationActions({
    ports,
    call,
    phase: state.phase,
    prepareText: textChoice.prepare,
    viewed,
    view,
    refresh,
  });
  const deliver = useDelivery({
    ports,
    viewed,
    selected: session.conversationId,
    prepareText: textChoice.prepare,
    calling,
    view,
    refresh,
    onSent: () => setSentCount((count) => count + 1),
  });
  const typed = useTypedStatus(ports, history, session.typed);
  const items = useMemo(
    () => (viewed ? threadItems(history?.entries ?? [], session.entries, viewed, typed) : []),
    [viewed, history, session.entries, typed],
  );
  const board = useTaskBoard(session);
  const { title, page } = visibleConversation(viewed, conversations.page, history, items, titles);
  return {
    inboxRevision,
    state,
    call,
    calling,
    signInRequired,
    callStatusRevision: `${callRevision}:${session.snapshots}:${spoken}`,
    ...location,
    live: session.conversationId,
    folder: session.folder,
    autoApprove: session.approvalMode === 'auto',
    notice: notice ?? endNotice(state),
    title: location.unavailable ? '' : title,
    titleOf,
    rename,
    loading: !!viewed && !history,
    historyFailed: history?.failed ?? false,
    items,
    ...activityView(board, viewed, session.conversationId, page),
    recorded: useMemo(() => recordedActivity(items), [items]),
    conversations: { ...conversations, page },
    ...{ deliver, textChoice },
    sentCount,
    ...typedActivity(typed, viewed),
    keys: { muted: state.muted === true, soundOff: state.soundOff === true },
    toggleMute: () => call.mute(!state.muted),
    toggleSound: () => call.setSound(state.soundOff !== true),
    download: (id: string) => downloadConversation(ports, id),
    copyLink: (id: string) => copyConversationLink(ports, id),
    ...actions,
  };
}
export type Workspace = ReturnType<typeof useWorkspace>;

function useTaskBoard(session: SessionState) {
  return useMemo(
    () => taskBoard(session.tasks, session.requests, session.activeVoiceTools),
    [session.tasks, session.requests, session.activeVoiceTools],
  );
}

function useViewedHistory(
  ports: Ports,
  { sessionId, conversationId, snapshots, historyReloads, entries }: SessionState,
) {
  const { viewed, unreadable, target, show, showing } = useConversationRoute(ports.env.route);
  const [fileCheck, setFileCheck] = useState(0);
  const refreshHistory = useCallback(() => setFileCheck((value) => value + 1), []);
  const openTarget = (id: string, from: HistoryTarget['from'], sequence?: number) =>
    // Re-read even if this conversation or entry is already open.
    show(id, 'push', { from, ...(sequence === undefined ? {} : { sequence }) });
  const savedFile = useMemo(
    () =>
      Object.values(entries)
        .reverse()
        .find(
          (entry) =>
            entry.conversationId === viewed &&
            (entry.attachments?.length || entry.toolEvent?.kind === 'agent_result'),
        ),
    [entries, viewed],
  );
  const history = useHistory(
    ports,
    viewed,
    // A conversation other than the selected one has no version to compare, so every new
    // snapshot reads it once more. The selected one reads again only after its version moved.
    `${sessionId} ${viewed === conversationId ? historyReloads : snapshots} ${fileCheck} ${savedFile?.sequence}`,
    target,
    snapshots,
  );
  return {
    viewed,
    view: { show, showing },
    history,
    target,
    unavailable: unreadable || history?.missing === true,
    signInNeeded: history?.unauthorized === true,
    destination: historyDestination(target, history),
    openResult: (hit: ConversationSearchHit) =>
      openTarget(hit.conversation.id, 'search', hit.sequence),
    openInboxOrigin: ({ origin }: InboxItem) =>
      openTarget(origin.conversationId, 'inbox', origin.sequence),
    files: {
      conversation: viewed,
      checked: history?.entries,
      stale: history?.failed ?? false,
      refresh: refreshHistory,
    },
  };
}

function historyDestination(target: HistoryTarget | undefined, history: History | undefined) {
  if (!target || !history) return;
  const entry = history.entries.find(({ sequence }) => sequence === target.sequence);
  const missing = history.missing || (!history.failed && target.sequence !== undefined && !entry);
  return {
    target,
    itemId: entry ? transcriptItemId(entry) : undefined,
    unavailable: missing,
  };
}

/** The link holds only the public ID. Opening it shows the history and starts nothing. */
async function copyConversationLink({ env }: Ports, id: string): Promise<boolean> {
  try {
    await env.copy(env.route.link(conversationPath(id)));
    return true;
  } catch {
    return false;
  }
}

async function downloadConversation({ api, env }: Ports, id: string): Promise<void> {
  const { conversation, entries } = await api.view(id, { includeAttachmentStatus: true });
  if (conversation.id !== id || entries.some((entry) => entry.conversationId !== id))
    throw new Error('Unexpected conversation in export');
  const file = new Blob([conversationMarkdown(conversation, entries)], {
    type: 'text/markdown;charset=utf-8',
  });
  env.download(file, conversationFilename(conversation));
}

type View = Pick<ReturnType<typeof useConversationRoute>, 'show' | 'showing'>;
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
  const title = owner ? displayTitle(owner.title, owner.titleSource) : undefined;
  const waiting = board.waiting > 0;
  const label = `${waiting ? 'Waiting' : 'Work in progress'} in selected conversation${title ? `: ${title}` : ''}`;
  return { id, title, summary: board.summary, label, waiting };
}

function typedActivity(typed: Record<string, TypedMessage>, viewed: string | undefined) {
  const pending = Object.values(typed).filter(
    (message) => message.conversationId === viewed && ['queued', 'running'].includes(message.state),
  );
  const currentTyped = pending.find(({ state }) => state === 'running') ?? pending[0];
  return { currentTyped, working: currentTyped !== undefined };
}

function useTitles(api: Ports['api']) {
  const [titles, setTitles] = useState<Record<string, Conversation>>({});
  const titled = useCallback((conversation: Conversation) => {
    setTitles((previous) => {
      if (
        previous[conversation.id]?.titleSource === 'manual' &&
        conversation.titleSource === 'model'
      )
        return previous;
      return { ...previous, [conversation.id]: conversation };
    });
  }, []);
  return {
    titles,
    titled,
    titleOf: (id: string) => titles[id],
    rename: async (id: string, title: string) => titled(await api.rename(id, title)),
  };
}

function applyTitles(page: Page, titles: Record<string, Conversation>): Page {
  if (!page) return;
  return {
    ...page,
    conversations: page.conversations.map((entry) => {
      const update = titles[entry.id];
      return update ? { ...entry, title: update.title, titleSource: update.titleSource! } : entry;
    }),
  };
}

function visibleConversation(
  viewed: string | undefined,
  original: Page,
  history: History | undefined,
  items: ThreadItem[],
  titles: Record<string, Conversation>,
): { title: string; page: Page } {
  const page = applyTitles(original, titles);
  if (!viewed) return { title: '', page };
  const listed = page?.conversations.find((entry) => entry.id === viewed);
  const saved = [titles[viewed], listed, history?.conversation].find((item) => item?.titleSource);
  if (saved) return { title: saved.title, page };
  const opening = items.find((item) => item.role === 'user' && item.text.trim());
  if (!history || history.failed || !opening?.fresh)
    return {
      title: displayTitle(listed?.title ?? history?.conversation?.title ?? emptyTitle),
      page,
    };
  const title = transcriptTitle(opening.text);
  return { title: displayTitle(title), page: withOpeningTitle(page, viewed, title) };
}

function withOpeningTitle(page: Page, id: string, title: string): Page {
  if (!page) return;
  return {
    ...page,
    conversations: page.conversations.map((entry) =>
      entry.id === id ? { ...entry, title } : entry,
    ),
  };
}

/** Uploads the files, then posts the message into the conversation that is shown. */
function useDelivery({
  ports: { api },
  viewed,
  selected,
  prepareText,
  calling,
  view,
  refresh,
  onSent,
}: {
  ports: Ports;
  viewed: string | undefined;
  selected: string | undefined;
  prepareText: (id: string) => Promise<unknown>;
  calling: boolean;
  view: View;
  refresh: () => void;
  onSent: () => void;
}): Deliver {
  // Kept until a send succeeds: the server recognises a retry only in the same conversation.
  const started = useRef<string>(undefined);
  const follow = (id: string, origin: string | undefined) => {
    // A conversation that already has its address keeps it. Only a new one takes the start
    // view's place, and only while the reader has not moved on.
    if (origin === undefined && view.showing() === undefined) view.show(id, 'replace');
    // Keep reading the stream that will deliver this message and its reply.
    if (id !== selected) refresh();
    // Scrolling follows the conversation that was written to, not the one now in view.
    if (view.showing() === id) onSent();
  };
  const post = async (id: string, { text, files, key }: Parameters<Deliver>[0]) => {
    const attachments = [];
    for (const file of files) attachments.push(await api.upload(id, file, file.key));
    const uploaded = attachments as NonNullable<TypedMessageInput['attachments']>;
    await api.send(id, { text, ...(uploaded.length ? { attachments: uploaded } : {}) }, key);
  };
  return async (content) => {
    if (!viewed && calling) throw new Error('A call is running.');
    const origin = viewed;
    const known = viewed ?? started.current;
    const id = known ?? (started.current = (await api.create(true)).conversation.id);
    // Live updates follow the selected conversation; selecting opens no audio.
    // One that was just created is selected already.
    if (known && !calling && known !== selected) await api.resume(known);
    try {
      if (!viewed) await prepareText(id);
      await post(id, content);
    } catch (error) {
      // A refusal means nothing was accepted there, so the next try may start over.
      if (error instanceof ApiError && error.status < 500) started.current = undefined;
      throw error;
    }
    started.current = undefined;
    follow(id, origin);
  };
}

function conversationActions({
  ports,
  call,
  phase,
  prepareText,
  viewed,
  view,
  refresh,
}: {
  ports: Ports;
  call: ReturnType<typeof useCall>['call'];
  phase: Phase;
  prepareText: (id: string) => Promise<unknown>;
  viewed: string | undefined;
  view: View;
  refresh: () => void;
}) {
  const [deletion, setDeletion] = useState<Deletion>();
  const [pendingStart, setPendingStart] = useState<string>();
  useEffect(() => {
    if (!pendingStart) return;
    if (phase === 'active' && !viewed) view.show(pendingStart, 'replace');
    if (phase === 'idle' || phase === 'active') setPendingStart(undefined);
  }, [pendingStart, phase, view.show, viewed]);
  const { api } = ports;
  return {
    deletion,
    awaitingCall: pendingStart !== undefined,
    open: (id: string) => view.show(id),
    home: () => view.show(undefined),
    start: (exchanged?: () => void) =>
      call.start(async (current) => {
        const id = (await api.create(true)).conversation.id;
        await prepareText(id);
        if (current()) setPendingStart(id);
        refresh();
      }, exchanged),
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
          draftStore.clear(conversation.id);
          // The answer can come late: replace only the entry that still shows this conversation.
          if (view.showing() === conversation.id) view.show(undefined, 'replace');
          refresh();
        },
        () => setDeletion({ conversation, failed: true }),
      );
    },
  };
}
