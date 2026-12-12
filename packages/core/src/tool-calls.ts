import { parseId } from './contracts';
import type { Call, ExternalEnvelope, Identity, SessionId, ToolCallData } from './contracts';
import { ToolCallData as validData } from './generated/validators.js';
import type { Store } from './store';

/** Durable deduplication is scoped to the OVH session, not a provider connection. */
export class ToolCalls {
  constructor(
    private readonly store: Store,
    private readonly sessionId: SessionId,
    private readonly ids: Identity,
  ) {
    this.interrupt(true);
  }
  data(call: Call): ToolCallData {
    if (!validData(call.data)) throw new Error('Invalid persisted tool call');
    return call.data;
  }
  prepare(input: Omit<ToolCallData, 'result'>): { call: Call; fresh: boolean } {
    const prior = this.store.calls(this.sessionId).find((call) => {
      const prior = this.data(call);
      return (
        prior.taskId === input.taskId &&
        prior.scope === input.scope &&
        prior.providerCallId === input.providerCallId
      );
    });
    if (prior) return { call: prior, fresh: false };
    const call: Call = {
      id: parseId('call', this.ids.next('call')),
      sessionId: this.sessionId,
      state: 'requested',
      data: { ...input },
    };
    this.store.putRecord(call);
    return { call, fresh: true };
  }
  running(call: Call): void {
    call.state = 'running';
    this.store.putRecord(call);
  }
  cancel(id: Call['id']): void {
    const call = this.store.calls(this.sessionId).find((value) => value.id === id);
    if (!call) return;
    if (call.state === 'requested') call.state = 'cancelled';
    else if (call.state === 'running') call.state = 'unknown';
    else return;
    this.store.putRecord(call);
  }
  finish(call: Call, result: ExternalEnvelope, state: Call['state']): void {
    call.data = {
      ...this.data(call),
      result: {
        id: result.id,
        source: result.source,
        kind: result.kind,
        time: result.time,
        text: result.text,
      },
    };
    // An interrupted effect stays unknown even if it eventually returns.
    const current = this.store.calls(this.sessionId).find((value) => value.id === call.id);
    call.state = current?.state === 'unknown' ? 'unknown' : state;
    this.store.putRecord(call);
  }
  interrupt(all = false, taskId?: import('./contracts').TaskId): void {
    for (const call of this.store.calls(this.sessionId)) {
      const task = this.data(call).taskId;
      if (
        (!all && (task !== taskId || this.data(call).typedMessageId !== undefined)) ||
        !['requested', 'running', 'waiting_input'].includes(call.state)
      )
        continue;
      call.state = 'unknown';
      this.store.putRecord(call);
    }
  }
}

export function taskToolResults(
  store: Store,
  sessionId: SessionId,
  taskId: ToolCallData['taskId'],
) {
  return store
    .calls(sessionId)
    .flatMap(({ data }) =>
      validData(data) && data.taskId === taskId && data.result
        ? [{ name: data.name, result: data.result }]
        : [],
    );
}
