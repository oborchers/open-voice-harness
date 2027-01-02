import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { endNotice, inCall } from '../state/call';
import { conversationFilename, conversationMarkdown } from '../state/conversation-markdown';
import type { Phase } from '../state/call';
import { recordedActivity } from '../state/recorded-activity';
import type { SessionState } from '../state/session';
import { taskBoard, type Board } from '../state/tasks';
import type { Conversation, TypedMessage, TypedMessageInput } from '@ovh/core/contracts';
import type { Deletion } from './delete-dialog';
import { displayTitle, emptyTitle } from './title';
import { useCall, useSession } from './hooks';
import {
  useConversation,
  useConversationList,
  useConversationWrites,
} from './conversation-queries';
import { refresh as readAgain } from '../platform/server-state';
import { useViewedHistory, useWindowView } from './viewed-history';
import type { useConversationRoute } from './conversation-route';
import { conversationPath } from '../platform/paths';
import type { Ports } from './hooks';
import { ApiError } from '../platform/api';
import { useConversationTextChoice } from './conversation-text-choice';
import { useShownTexts } from './use-conversation-texts';
import { settingsQueries } from './settings-queries';
import { useTypedStatus } from './use-typed-status';
import type { Deliver } from './use-draft';
import { draftStore } from '../platform/draft-store';

/** Tells the shown file whether this browser is in a call, also while it connects again. */
function inCallTexts(shown: ReturnType<typeof useShownTexts>, inCall: boolean) {
  return { ...shown, artifact: { ...shown.artifact, inCall } };
}

/** The conversation currently shown, the call, and the actions connecting them. */
export function useWorkspace(ports: Ports) {
  const { state, call } = useCall(ports);
  const [generation, setGeneration] = useState(0);
  const [sentCount, setSentCount] = useState(0);
  const refresh = useCallback(() => setGeneration((value) => value + 1), []);
  const live = useSession(ports, generation, refresh);
  const { session, notice, callRevision, signInRequired, connection } = live;
  const spoken = Object.values(session.entries).some((entry) => entry.role === 'user');
  const calling = inCall(state.phase);
  const conversations = useConversationList(ports.api, !signInRequired);
  const { rename } = useConversationWrites(ports.api);
  const { history, keepArtifact, view, ...location } = useViewedHistory(ports, session);
  const { viewed } = location;
  const held = { viewed, history, keep: keepArtifact, forget: location.forget };
  const shown = useShownTexts(ports, session, held, !signInRequired);
  // Until its own read answers, the heading shows what the list already read about it.
  const listed = conversations.items?.find(({ id }) => id === viewed);
  const opened = useConversation(ports.api, viewed, !signInRequired, listed);
  const textChoice = useConversationTextChoice(ports.api, viewed, session.conversationId);
  const approval = useQuery({
    ...settingsQueries.approvalMode(ports.api),
    enabled: !signInRequired,
  });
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
  const { items, ...windowView } = useWindowView(history, location, session, viewed, typed);
  const board = useTaskBoard(session);
  const title = viewed ? displayTitle(opened?.title ?? emptyTitle, opened?.titleSource) : '';
  return {
    state,
    call,
    calling,
    ...inCallTexts(shown, calling || state.status === 'reload_resume'),
    ...{ signInRequired, connection },
    callStatusRevision: `${callRevision}:${session.snapshots}:${spoken}`,
    ...location,
    ...windowView,
    live: session.conversationId,
    folder: session.folder,
    autoApprove: approval.data === 'auto',
    notice: notice ?? endNotice(state),
    title: location.unavailable ? '' : title,
    rename,
    loading: !!viewed && !history,
    historyFailed: history?.failed ?? false,
    items,
    ...activityView(board, viewed, session.conversationId, conversations.items),
    recorded: useMemo(() => recordedActivity(items), [items]),
    conversations,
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
type Listed = Conversation[] | undefined;
const noActivity = taskBoard({}, {});

function activityView(
  board: Board,
  viewed: string | undefined,
  selected: string | undefined,
  listed: Listed,
) {
  const viewedSelected = !!viewed && viewed === selected;
  const other =
    !viewedSelected && selected && board.summary
      ? otherActivity(board, selected, listed)
      : undefined;
  return {
    viewedSelected,
    selectedBoard: board,
    board: viewedSelected ? board : noActivity,
    activityElsewhere: other,
  };
}

function otherActivity(board: Board, id: string, listed: Listed) {
  const owner = listed?.find((entry) => entry.id === id);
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
  const client = useQueryClient();
  return {
    deletion,
    awaitingCall: pendingStart !== undefined,
    open: (id: string) => view.show(id),
    home: () => view.show(undefined),
    start: (exchanged?: () => void) =>
      call.start(async (current, early) => {
        const id = (await api.create(true, early)).conversation.id;
        await prepareText(id);
        if (current()) setPendingStart(id);
        refresh();
      }, exchanged),
    resume: (id: string) =>
      call.start(async (_current, early) => {
        await api.resume(id, early);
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
          readAgain(client, 'conversations');
          refresh();
        },
        () => setDeletion({ conversation, failed: true }),
      );
    },
  };
}
