import { parseId } from './contracts';
import type {
  ApprovalMode,
  DatabasePort,
  Identity,
  JsonValue,
  SessionId,
  PendingInput,
  PendingInputPort,
  Clock,
} from './contracts';

interface ApprovalStore {
  approvals: ApprovalModes;
  conversations: { history(id: SessionId): { sequence: number }[] };
  snapshot(id: SessionId): { session: { folder: string } };
  transaction<T>(work: () => T): T;
  recordEvent(id: SessionId, type: string, data: unknown): void;
}

/** One durable setting per working folder, shared by every conversation runtime. */
export class ApprovalModes {
  private readonly listeners = new Set<() => void>();
  constructor(private readonly db: DatabasePort) {}
  get(folder: string, fallback: ApprovalMode = 'ask'): ApprovalMode {
    const row = this.db.query('SELECT mode FROM approval_modes WHERE folder=?').get(folder) as {
      mode: ApprovalMode;
    } | null;
    return row?.mode ?? fallback;
  }
  set(
    store: ApprovalStore,
    sessionId: SessionId,
    mode: ApprovalMode,
    fallback: ApprovalMode = 'ask',
  ): void {
    const folder = store.snapshot(sessionId).session.folder;
    const previous = this.get(folder, fallback);
    store.transaction(() => {
      this.db
        .query(
          'INSERT INTO approval_modes VALUES(?,?) ON CONFLICT(folder) DO UPDATE SET mode=excluded.mode',
        )
        .run(folder, mode);
      if (previous === mode) return;
      const sessions = this.db.query('SELECT id FROM sessions WHERE folder=?').all(folder) as {
        id: SessionId;
      }[];
      for (const session of sessions)
        store.recordEvent(session.id, 'approvals.mode_changed', { mode, previous, folder });
    });
    if (previous !== mode) for (const listener of this.listeners) listener();
  }
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/** Voice activation always prepares a separate question, even when permissions are automatic. */
export function voiceApprovalMode(
  ports: {
    store: ApprovalStore;
    sessionId: SessionId;
    inputs: PendingInputPort & { list(): PendingInput[] };
    ids: Identity;
    clock: Clock;
    fallback: ApprovalMode;
    strings: { [key: string]: string };
  },
  requested: 'get' | ApprovalMode,
): JsonValue {
  const { store, sessionId } = ports;
  const folder = store.snapshot(sessionId).session.folder;
  const mode = store.approvals.get(folder, ports.fallback);
  if (requested === 'get' || requested === mode) return { mode };
  if (requested === 'ask') {
    store.approvals.set(store, sessionId, requested, ports.fallback);
    return { mode: requested };
  }
  let input = ports.inputs.list().find((entry) => entry.correlationId === 'approval-mode:auto');
  if (!input) {
    input = {
      requestId: parseId('req', ports.ids.next('req')),
      source: 'approval_mode',
      correlationId: 'approval-mode:auto',
      kind: 'permission',
      question: ports.strings['approval_auto_question']!,
      options: [
        { id: 'confirm-auto', label: ports.strings['approval_auto_confirm']!, kind: 'allow_once' },
        { id: 'keep-ask', label: ports.strings['approval_auto_decline']!, kind: 'reject_once' },
      ],
      details: {
        action: 'approval_mode',
        mode: 'auto',
        afterSequence: store.conversations.history(sessionId).at(-1)?.sequence ?? 0,
      },
      expiresAt: new Date(Date.parse(ports.clock.now()) + 60_000).toISOString(),
    };
    ports.inputs.add(input, (answer) => {
      if (answer.outcome === 'answered' && answer.optionId === 'confirm-auto')
        store.approvals.set(store, sessionId, 'auto', ports.fallback);
      return Promise.resolve();
    });
  }
  return {
    mode,
    state: 'confirmation_required',
    request: JSON.parse(JSON.stringify(input)) as JsonValue,
  };
}
