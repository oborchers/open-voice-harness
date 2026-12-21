import { storedExternalEnvelope } from '@ovh/core';
import type { Store } from '@ovh/core';
import type {
  Event,
  JsonValue,
  LiveAdapter,
  SessionId,
  TranscriptEntry,
} from '@ovh/core/contracts';

const finalStates = ['completed', 'failed', 'cancelled', 'unknown', 'expired'];

interface Outcome {
  callId: string;
  source: string;
  entry: TranscriptEntry;
}

function started(store: Store, callId: string): string | undefined {
  const data = store.record(callId)?.data as { startedAt?: JsonValue } | undefined;
  return typeof data?.startedAt === 'string' ? data.startedAt : undefined;
}

/**
 * The outcome of a Task that this call started goes into the model's context as soon as it is
 * known, in the form of a synchronous tool result. The spoken announcement stays with the queued
 * message and its pause rule. One provider connection receives each outcome at most once; a new
 * connection starts without the context and receives it again.
 */
export class VoiceTaskResults {
  private readonly given = new Map<string, number>();
  private unsubscribe: (() => void) | undefined;
  private queued = false;
  private generation = -1;
  constructor(
    private readonly options: {
      store: Store;
      sessionId: SessionId;
      live: LiveAdapter;
    },
    private readonly holdAttention: () => boolean,
  ) {}
  start(): void {
    const { store, sessionId } = this.options;
    this.generation = store.session(sessionId).providerGen;
    this.unsubscribe ??= store.subscribe((event) => this.observe(event));
    this.offer();
  }
  /** Retry what a rejected or lost injection left over, at the next provider event. */
  event(): void {
    if (this.unsubscribe && this.pending().length) this.offer();
  }
  close(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }
  private observe(event: Event): void {
    if (event.sessionId !== this.options.sessionId || event.type !== 'conversation.transcript')
      return;
    // The transcript event is published inside the writing transaction. Offer after it.
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      if (this.unsubscribe) this.offer();
    });
  }
  private pending(): Outcome[] {
    const { store, sessionId } = this.options;
    const call = store.voice.transcriptStart(sessionId);
    if (!call) return [];
    return store.conversations.history(sessionId).flatMap((entry: TranscriptEntry) => {
      const task = entry.toolEvent;
      const callId = task?.callId;
      if (task?.kind !== 'task_reply' || !callId || !finalStates.includes(task.state)) return [];
      if (entry.sequence <= call.sequence || this.given.get(callId) === this.generation) return [];
      if ((started(store, callId) ?? '') < call.time) return [];
      return [{ callId, source: `mcp:${task.source ?? 'unknown'}/${task.tool}`, entry }];
    });
  }
  private offer(): void {
    const { store, sessionId, live } = this.options;
    if (live.capabilities.contextInjection === 'unsupported' || this.holdAttention()) return;
    for (const { callId, source, entry } of this.pending()) {
      const envelope = storedExternalEnvelope({
        id: callId,
        kind: 'tool_result',
        source,
        time: entry.time,
        text: entry.text,
      });
      let accepted = false;
      try {
        accepted = live.inject(envelope, 'silent') !== false;
      } catch {
        // A closed provider keeps the result for the next connection.
      }
      store.recordEvent(sessionId, 'live.task_result_context', {
        callId,
        providerGen: this.generation,
        accepted,
      });
      if (!accepted) return;
      this.given.set(callId, this.generation);
    }
  }
}
