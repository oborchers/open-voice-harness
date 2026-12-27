import {
  AssistantRuntimeProvider,
  ThreadPrimitive,
  useExternalStoreRuntime,
  useThreadViewport,
} from '@assistant-ui/react';
import type { ThreadMessageLike } from '@assistant-ui/react';
import { useEffect, useMemo, useRef } from 'react';
import type { ReactNode, RefObject } from 'react';
import { threadItemTarget, type ThreadItem } from '../state/thread';
import { groupToolCalls, type ThreadRow } from '../state/tool-groups';
import type { BrowserEnv } from '../platform/browser';
import { AssistantMessage, focusTranscriptItem, MessageEnv, UserMessage } from './message';
import { JumpToEnd } from './jump-to-end';
import { EarlierMessages, NewerMessages } from './history-edges';
import { useOlderMessages } from './older-messages';
import { SeenRows } from './seen-rows';
import type { Ports } from './hooks';
import type { Workspace } from './workspace';

interface Now {
  conversation: string | undefined;
  /** The user's turn being spoken. */
  liveId: string | undefined;
  /** The answer being played. */
  playingId: string | undefined;
  inCall: boolean;
  openQuestions: ReadonlySet<string> | undefined;
}
/** Without the list of open questions, a question counts as open, so none gets folded unseen. */
function extras(item: ThreadItem, openQuestions: Now['openQuestions']) {
  const { attachments, sender, topic, context, error, requestId } = item;
  const waits = !!requestId && (openQuestions?.has(requestId) ?? true);
  return {
    ...(attachments ? { attachments } : {}),
    ...(sender ? { sender } : {}),
    ...(topic ? { topic } : {}),
    ...(context ? { context } : {}),
    ...(waits ? { open: true } : {}),
    ...(error ? { error } : {}),
  };
}
function content(item: ThreadItem, text: string): Exclude<ThreadMessageLike['content'], string> {
  const { id, toolEvent: tool } = item;
  if (!tool || tool.kind === 'task_reply' || item.replyTo) return [{ type: 'text', text }];
  const details = [tool.detail, tool.kind === 'agent_result' ? text : '']
    .filter(Boolean)
    .join('\n\n');
  return [{ type: 'tool-call', toolCallId: id, toolName: tool.tool, argsText: details, args: {} }];
}
/** The answer to the latest user turn, while audio plays and nothing has settled it. */
function playingAnswer(items: ThreadItem[]): string | undefined {
  const answer = [...items].reverse().find((item) => item.role !== 'agent');
  // Audio can precede its text, which must not mark an earlier answer.
  return answer?.role === 'assistant' && answer.playback === 'unconfirmed' ? answer.id : undefined;
}
function converter({ conversation, liveId, playingId, inCall, openQuestions }: Now) {
  return (item: ThreadRow): ThreadMessageLike => {
    // Display captions without indenting the row. The projection preserves every delta.
    const text = item.text.trimStart();
    return {
      id: item.id,
      role: item.role === 'user' ? 'user' : 'assistant',
      createdAt: new Date(item.time),
      content: item.calls?.flatMap((call) => content(call, call.text)) ?? content(item, text),
      metadata: {
        custom: {
          time: item.time,
          ...(item.playback ? { playback: item.playback } : {}),
          speaking: item.id === playingId,
          ...(item.source ? { source: item.source } : {}),
          ...(item.toolEvent ? { toolEvent: item.toolEvent } : {}),
          id: item.id,
          conversation,
          ...(item.calls ? { calls: item.calls } : {}),
          ...(item.replyTo ? { replyTo: item.replyTo } : {}),
          ...(item.inbox ? { inbox: item.inbox } : {}),
          live: item.id === liveId,
          fresh: inCall && item.fresh,
          text,
          ...(item.role === 'assistant' && !item.toolEvent && text
            ? { answerText: item.text }
            : {}),
          ...extras(item, openQuestions),
          outputLimited: item.outputLimited,
        },
      },
    };
  };
}
function useConverter(
  items: ThreadItem[],
  {
    conversation,
    inCall,
    playing,
    openQuestions,
  }: Pick<Now, 'conversation' | 'inCall' | 'openQuestions'> & { playing: boolean },
) {
  const last = items.at(-1);
  const liveId = inCall && last?.role === 'user' ? last.id : undefined;
  const playingId = inCall && playing ? playingAnswer(items) : undefined;
  return useMemo(
    () => converter({ conversation, liveId, playingId, inCall, openQuestions }),
    [conversation, liveId, playingId, inCall, openQuestions],
  );
}
/** The input row below sends by itself, so the thread's own composer stays unused. */
export const refuse = () => Promise.resolve();

function FollowSentMessage({ sentCount }: { sentCount: number }) {
  const scrollToBottom = useThreadViewport((viewport) => viewport.scrollToBottom);
  const previous = useRef(sentCount);
  useEffect(() => {
    if (previous.current === sentCount) return;
    previous.current = sentCount;
    scrollToBottom();
  }, [sentCount, scrollToBottom]);
  return null;
}

/**
 * The end of a call brings the reader to the end of the history, wherever they were reading
 * during it. From there on the thread follows later content, and they are free to move up again.
 */
export function FollowCallEnd({
  inCall,
  calling,
}: {
  /** The call of this browser belongs to the conversation in view. */
  inCall: boolean;
  /** This browser holds a call, in this conversation or another. */
  calling: boolean;
}) {
  const scrollToBottom = useThreadViewport((viewport) => viewport.scrollToBottom);
  const held = useRef(inCall);
  useEffect(() => {
    if (held.current && !calling) scrollToBottom({ behavior: 'instant' });
    // The view can stop being the call's own a moment before the call is over.
    held.current = calling && (inCall || held.current);
  }, [inCall, calling, scrollToBottom]);
  return null;
}

function useDestinationFocus(
  env: BrowserEnv,
  log: RefObject<HTMLDivElement | null>,
  destination: Workspace['destination'],
  items: ThreadItem[],
) {
  const after = useRef<NonNullable<Workspace['destination']>['target']>(undefined);
  const target = destination?.target;
  // A merged row keeps the place of the entry that opened it, so a place matches by either.
  const entry =
    items.find(({ id }) => id === destination?.itemId) ??
    items.find(({ sequence }) => target?.sequence !== undefined && sequence === target.sequence);
  const itemTarget = entry ? threadItemTarget(entry) : undefined;
  useEffect(() => {
    if (!target || after.current === target) return;
    // The thread renders the newly loaded history before the target receives focus.
    return env.later(() => {
      const area = log.current;
      if (!area) return;
      const item = itemTarget && area.ownerDocument.getElementById(itemTarget);
      if (item && area.contains(item)) focusTranscriptItem(item);
      else {
        area.focus({ preventScroll: true });
        // Without a place to go to, such as for a text, the conversation stays at its end.
        if (target.sequence !== undefined) area.scrollIntoView({ block: 'start' });
      }
      after.current = target;
    });
  }, [env, log, target, itemTarget]);
}

export function Thread({
  ports,
  files,
  items,
  destination,
  openingResult,
  inCall,
  playing,
  sentCount,
  openQuestions,
  edges,
  empty,
  footer,
  head,
}: {
  ports: Ports;
  files: Workspace['files'];
  items: ThreadItem[];
  destination: Workspace['destination'];
  openingResult: boolean;
  inCall: boolean;
  /** Provider audio is coming out of this device. */
  playing: boolean;
  sentCount: number;
  /** The questions that wait in this conversation. Absent while that is not known. */
  openQuestions?: ReadonlySet<string> | undefined;
  edges: Workspace['edges'];
  empty: string;
  footer?: ReactNode;
  /** The title and its details, at the start of the history. */
  head?: ReactNode;
}) {
  const { env } = ports;
  const { conversation } = files;
  const log = useRef<HTMLDivElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  useDestinationFocus(env, log, destination, items);
  const older = useOlderMessages(env, viewport, edges, { conversation, first: items[0]?.id });
  const convertMessage = useConverter(items, { conversation, inCall, playing, openQuestions });
  const messages = useMemo(() => groupToolCalls(items), [items]);
  const runtime = useExternalStoreRuntime({
    messages,
    convertMessage,
    onNew: refuse,
  });
  return (
    <MessageEnv.Provider value={env}>
      <AssistantRuntimeProvider runtime={runtime}>
        <ThreadPrimitive.Root className="relative flex min-h-0 flex-1 flex-col">
          <ThreadPrimitive.Viewport
            ref={viewport}
            {...older.handlers}
            className="fade-top min-h-0 flex-1 overflow-y-auto px-4 [overflow-anchor:none]"
            scrollToBottomOnInitialize={!openingResult}
            scrollToBottomOnThreadSwitch={!openingResult}
          >
            <FollowSentMessage sentCount={sentCount} />
            {head && <div className="mx-auto w-full max-w-3xl pt-6">{head}</div>}
            <div
              ref={log}
              tabIndex={-1}
              role="log"
              aria-label="Transcript"
              // Messages added above are history, so they are not read out.
              {...(older.inserting ? { 'aria-live': 'off' as const } : {})}
              className="mx-auto flex w-full max-w-3xl flex-col gap-6 pt-6 pb-4"
            >
              {!items.length && <p className="py-8 text-center text-sm text-muted">{empty}</p>}
              <EarlierMessages edges={edges} load={older.load} />
              <SeenRows access={ports.api.inbox}>
                <ThreadPrimitive.Messages components={{ UserMessage, AssistantMessage }} />
              </SeenRows>
              <NewerMessages edges={edges} />
              {footer}
            </div>
          </ThreadPrimitive.Viewport>
          <JumpToEnd />
        </ThreadPrimitive.Root>
      </AssistantRuntimeProvider>
    </MessageEnv.Provider>
  );
}
