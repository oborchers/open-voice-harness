import type { DeskPort } from '@ovh/agents';
import type { Store } from '@ovh/core';
import type { SessionId } from '@ovh/core/contracts';

/** The decisions and sheets of the folder of a conversation. */
export function deskPort(store: Store, sessionId: SessionId): DeskPort {
  const { desk } = store.workspace;
  const folder = () => store.session(sessionId).folder;
  return {
    enabled: () => desk.enabled(),
    brief: () => desk.brief(folder()),
    list: (name, offset) => desk.list(folder(), name, offset),
    read: (id, offset) => desk.read(folder(), id, offset),
    answer: ({ id, ...input }) => desk.answer(folder(), id, input),
  };
}
