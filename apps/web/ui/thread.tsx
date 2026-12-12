import {
  AssistantRuntimeProvider,
  ThreadPrimitive,
  useExternalStoreRuntime,
} from '@assistant-ui/react';
import type { ThreadMessageLike } from '@assistant-ui/react';
import { useCallback } from 'react';
import type { ReactNode } from 'react';
import type { ThreadItem } from '../state/thread';
import type { BrowserEnv } from '../platform/browser';
import { AssistantMessage, MessageEnv, UserMessage } from './message';

function converter(liveId: string | undefined, speaking: boolean) {
  return (item: ThreadItem): ThreadMessageLike => ({
    id: item.id,
    role: item.role === 'user' ? 'user' : 'assistant',
    createdAt: new Date(item.time),
    content: [{ type: 'text', text: item.text }],
    metadata: {
      custom: {
        time: item.time,
        uncertain: item.uncertain,
        ...(item.source ? { source: item.source } : {}),
        live: item.id === liveId,
        fresh: speaking && item.fresh,
        text: item.text,
        ...(item.attachments ? { attachments: item.attachments } : {}),
        ...(item.error ? { error: item.error } : {}),
      },
    },
  });
}
/** The input row below sends by itself, so the thread's own composer stays unused. */
export const refuse = () => Promise.resolve();

export function Thread({
  env,
  items,
  speaking,
  empty,
  footer,
}: {
  env: BrowserEnv;
  items: ThreadItem[];
  speaking: boolean;
  empty: string;
  footer?: ReactNode;
}) {
  const last = items.at(-1);
  const liveId = speaking && last?.role === 'user' ? last.id : undefined;
  const convertMessage = useCallback(
    (item: ThreadItem) => converter(liveId, speaking)(item),
    [liveId, speaking],
  );
  const runtime = useExternalStoreRuntime({ messages: items, convertMessage, onNew: refuse });
  return (
    <MessageEnv.Provider value={env}>
      <AssistantRuntimeProvider runtime={runtime}>
        <ThreadPrimitive.Root className="flex min-h-0 flex-1 flex-col">
          <ThreadPrimitive.Viewport className="fade-top min-h-0 flex-1 overflow-y-auto px-4">
            <div
              role="log"
              aria-label="Transcript"
              className="mx-auto flex w-full max-w-3xl flex-col gap-6 pt-6 pb-4"
            >
              {!items.length && <p className="py-8 text-center text-sm text-muted">{empty}</p>}
              <ThreadPrimitive.Messages components={{ UserMessage, AssistantMessage }} />
              {footer}
            </div>
          </ThreadPrimitive.Viewport>
        </ThreadPrimitive.Root>
      </AssistantRuntimeProvider>
    </MessageEnv.Provider>
  );
}
