import { parseId } from '../contracts';
import type {
  Call,
  ExternalEnvelope,
  Identity,
  JsonValue,
  SessionId,
  ToolCallData,
  TranscriptAttachment,
} from '../contracts';
import { ToolCallData as validData } from '../generated/validators.js';
import type { ToolCallStorePort, OrphanCallStorePort, TaskToolResultsPort } from './ports';

function interruptedState(state: Call['state']): 'cancelled' | 'unknown' | undefined {
  if (state === 'running') return 'unknown';
  if (state === 'requested' || state === 'waiting_input') return 'cancelled';
  return undefined;
}

const unfinished: Call['state'][] = ['requested', 'running', 'waiting_input'];

/** Durable deduplication is scoped to the OVH session, not a provider connection. */
export class ToolCalls {
  constructor(
    private readonly store: ToolCallStorePort,
    private readonly sessionId: SessionId,
    private readonly ids: Identity,
  ) {
    this.interrupt(true);
  }
  /** A crash can leave voice calls in conversations whose runtime is not loaded at start. */
  static interruptOrphans(
    store: OrphanCallStorePort,
    folder: string,
    loaded: readonly SessionId[],
  ): void {
    for (const call of store.remoteMcp.orphans(folder, loaded))
      store.putRecord({ ...call, state: interruptedState(call.state)! });
  }
  data(call: Call): ToolCallData {
    if (!validData(call.data)) throw new Error('Invalid persisted tool call');
    return call.data;
  }
  prepare(input: Omit<ToolCallData, 'result'>): { call: Call; fresh: boolean } {
    return this.store.transaction(() => {
      const prior = this.store.callByKey(this.sessionId, input);
      if (prior) return { call: prior, fresh: false };
      const call: Call = {
        id: parseId('call', this.ids.next('call')),
        sessionId: this.sessionId,
        state: 'requested',
        data: structuredClone(input),
      };
      this.store.putRecord(call);
      return { call, fresh: true };
    });
  }
  running(call: Call, startedAt: string): boolean {
    const current = this.store.record(call.id) as Call | undefined;
    if (
      current?.sessionId !== this.sessionId ||
      (current.state !== 'requested' && current.state !== 'waiting_input')
    )
      return false;
    const data = this.data(current);
    this.store.putRecord({
      ...current,
      state: 'running',
      data: data.scope.startsWith('live:')
        ? { ...(current.data as Record<string, JsonValue>), startedAt }
        : current.data,
    });
    return true;
  }
  defer(input: Pick<ToolCallData, 'scope' | 'providerCallId'>): boolean {
    const call = this.store.callByKey(this.sessionId, input);
    if (call?.state !== 'running') return false;
    call.data = { ...(call.data as Record<string, JsonValue>), deferred: true };
    this.store.putRecord(call);
    return true;
  }
  waitingForApproval(call: Call): void {
    call.state = 'waiting_input';
    this.store.putRecord(call);
  }
  cancel(id: Call['id']): void {
    const call = this.store.record(id) as Call | undefined;
    if (call?.sessionId !== this.sessionId) return;
    this.markInterrupted(call);
  }
  /** An abandoned call never sent anything, so its abort may already have marked it unknown. */
  finish(
    call: Call,
    result: ExternalEnvelope | undefined,
    state: Call['state'],
    { abandoned = false, attachments = [] as TranscriptAttachment[] } = {},
  ): boolean {
    const current = this.store.record(call.id) as Call | undefined;
    if (current?.sessionId !== this.sessionId) return false;
    if (!(abandoned ? [...unfinished, 'unknown'] : unfinished).includes(current.state))
      return false;
    if (result) {
      const { id, source, kind, time, text } = result;
      call.data = {
        ...this.data(current),
        result: { id, source, kind, time, text },
        ...(attachments.length ? { attachments } : {}),
      } as unknown as JsonValue;
    } else call.data = current.data;
    call.state = state;
    this.store.putRecord(call);
    return true;
  }
  interrupt(all = false, taskId?: import('../contracts').TaskId): void {
    for (const call of this.store.interruptedCalls(this.sessionId, all, taskId)) {
      this.markInterrupted(call);
    }
  }
  private markInterrupted(call: Call): void {
    const state = interruptedState(call.state);
    if (!state) return;
    call.state = state;
    this.store.putRecord(call);
  }
}

export function taskToolResults(
  store: TaskToolResultsPort,
  sessionId: SessionId,
  taskId: ToolCallData['taskId'],
) {
  return store
    .taskCalls(sessionId, taskId)
    .flatMap(({ data }) =>
      validData(data) && data.taskId === taskId && data.result
        ? [{ name: data.name, result: data.result }]
        : [],
    );
}
