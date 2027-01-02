import type { DeskPort } from '@ovh/agents';
import type { Desk, Store } from '@ovh/core';
import type { Scheduler, SessionId } from '@ovh/core/contracts';

/** How long an approval waits for its card to show, so that a visible text is not read out. */
const appearingMs = 1200;

/** The number or ID under which the call got an approval. */
const approvalRef = (value: unknown): string | undefined => {
  const found = value as { id?: string; number?: number; approval?: unknown } | null | undefined;
  return found?.approval ? String(found.number ?? found.id) : undefined;
};

/** Resolves once a screen reports the decision as open, or after a short while. */
function appears(desk: Desk, folder: string, id: string, scheduler: Scheduler): Promise<boolean> {
  if (desk.onScreen(folder, id)) return Promise.resolve(false);
  return new Promise((resolve) => {
    const done = (shown: boolean) => {
      stop();
      cancel();
      resolve(shown);
    };
    const stop = desk.onShown((shown) => shown === id && done(true));
    const cancel = scheduler.after(appearingMs, () => done(false));
  });
}

/** The decisions and sheets of the folder of a conversation. */
export function deskPort(store: Store, sessionId: SessionId, scheduler: Scheduler): DeskPort {
  const { desk } = store.workspace;
  const folder = () => store.session(sessionId).folder;

  /** The card of an approval opens after the call asked for it, so its text is looked at anew. */
  async function looked(result: object): Promise<object> {
    const fields = result as Record<string, unknown>;
    const field = ['first', 'next', 'decision'].find((name) => approvalRef(fields[name]));
    const ref = approvalRef(field ? fields[field] : fields);
    const id = ref && desk.idOf(folder(), ref);
    if (!id || !(await appears(desk, folder(), id, scheduler))) return result;
    const seen = desk.read(folder(), id);
    return field ? { ...fields, [field]: seen } : seen;
  }

  return {
    enabled: () => desk.enabled(),
    brief: () => desk.brief(folder()),
    list: async (name, offset) => looked(desk.list(folder(), name, offset)),
    read: async (id, offset) => looked(desk.read(folder(), id, offset)),
    answer: async ({ id, ...input }) => looked(desk.answer(folder(), id, input)),
  };
}
