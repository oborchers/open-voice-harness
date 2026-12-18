import { useEffect, useMemo, useRef, useState } from 'react';
import type { TypedMessage } from '@ovh/core/contracts';
import type { History } from './history';
import type { Ports } from './hooks';

/** Events only report changes, so typed completion reasons are read once. */
export function useTypedStatus(
  { api }: Ports,
  history: History | undefined,
  live: Record<string, TypedMessage>,
): Record<string, TypedMessage> {
  const [read, setRead] = useState<Record<string, TypedMessage>>({});
  const current = useRef({ read, live });
  current.current = { read, live };
  useEffect(() => {
    if (!history) return;
    const entries = history.entries.filter((entry) => entry.typedMessageId);
    for (const id of new Set(entries.map((entry) => entry.typedMessageId))) {
      const cached = current.current;
      if ([cached.read[id!], cached.live[id!]].some(terminal)) continue;
      api.message(history.id, id!).then(
        (message) => setRead((all) => ({ ...all, [message.id]: message })),
        () => {},
      );
    }
  }, [api, history]);
  return useMemo(() => merge(read, live), [read, live]);
}

/** Sent still awaits the provider's context acknowledgement. */
const terminal = (message: TypedMessage | undefined) =>
  message && !['queued', 'running', 'sent'].includes(message.state);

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
