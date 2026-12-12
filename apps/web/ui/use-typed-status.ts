import { useEffect, useMemo, useState } from 'react';
import type { TypedMessage } from '@ovh/core/contracts';
import type { History, Ports } from './hooks';

/** Events only report changes, so the state of unanswered messages is read once. */
export function useTypedStatus(
  { api }: Ports,
  history: History | undefined,
  live: Record<string, TypedMessage>,
): Record<string, TypedMessage> {
  const [read, setRead] = useState<Record<string, TypedMessage>>({});
  useEffect(() => {
    if (!history) return;
    const entries = history.entries.filter((entry) => entry.typedMessageId);
    const answered = new Set(
      entries.filter((entry) => entry.role !== 'user').map((entry) => entry.typedMessageId),
    );
    for (const { typedMessageId: id } of entries.filter((e) => !answered.has(e.typedMessageId)))
      api.message(history.id, id!).then(
        (message) => setRead((all) => ({ ...all, [message.id]: message })),
        () => {},
      );
  }, [api, history]);
  return useMemo(() => merge(read, live), [read, live]);
}

const unfinished = (message: TypedMessage) => ['queued', 'running'].includes(message.state);

/** The stream wins, except where it stopped listening before the message finished. */
function merge(read: Record<string, TypedMessage>, live: Record<string, TypedMessage>) {
  const all = { ...read };
  for (const [id, message] of Object.entries(live)) {
    const stored = read[id];
    all[id] = stored && unfinished(message) && newerRead(stored, message) ? stored : message;
  }
  return all;
}

function newerRead(stored: TypedMessage, message: TypedMessage): boolean {
  return !unfinished(stored) || (stored.response?.length ?? 0) > (message.response?.length ?? 0);
}
