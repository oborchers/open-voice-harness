import type { Store } from '@ovh/core';
import { externalEnvelope, profileText } from '@ovh/core';
import type {
  AttentionSignal,
  RuntimeConfig,
  SessionId,
  AttentionItem,
  LiveAdapter,
  LiveEvent,
} from '@ovh/core/contracts';

const failedResponses = ['failed', 'cancelled', 'incomplete'];

/**
 * Correlate append acknowledgements with durable delivery attempts. The model's acknowledgement is
 * acceptance. A provider without acknowledgements accepts at the transport send.
 */
export class AttentionPlayback {
  private current: { id: string; others: string[]; pending: string | undefined } | undefined;
  private readonly scheduled = new Map<string, string[]>();
  // Handed-off items that the model has not acknowledged yet, by envelope ID.
  private readonly awaiting = new Map<string, string[]>();
  private answered = false;
  // Responses seen so far, and the first new one after the handoff: the answer to this item.
  private readonly seen = new Set<string>();
  private answerId: string | undefined;
  private pendingStop: string[] | undefined;
  constructor(
    private readonly options: {
      attention: AttentionSignal;
      live: LiveAdapter;
      noticeInstructions?: string | undefined;
    },
  ) {}
  inject(priority: 'now' | 'pause' | 'silent'): boolean {
    const o = this.options,
      item = o.attention.take?.(priority);
    if (!item) return false;
    const others = item.additionalAttemptIds ?? [];
    this.answered = false;
    this.answerId = undefined;
    if (o.live.capabilities.contextInjection === 'unacknowledged')
      this.scheduled.set(item.envelope.id, [item.attemptId, ...others]);
    else {
      this.current = { id: item.attemptId, others, pending: item.envelope.id };
      this.awaiting.set(item.envelope.id, [item.attemptId, ...others]);
    }
    let queued = false;
    try {
      if (item.envelope.kind === 'task_notice' && o.noticeInstructions)
        o.live.inject(profileText(o.noticeInstructions), 'silent');
      queued = o.live.inject(item.envelope, item.mode, this.admission(item)) !== false;
    } catch {
      // Disconnection and transport rejection both leave delivery uncertain.
    }
    if (!queued) {
      this.scheduled.delete(item.envelope.id);
      this.awaiting.delete(item.envelope.id);
      for (const id of [item.attemptId, ...others]) o.attention.settle?.(id, { outcome: 'ended' });
    }
    return true;
  }
  private admission({ envelope, isCurrent }: AttentionItem): (() => boolean) | undefined {
    if (!isCurrent) return;
    return () => {
      if (isCurrent()) return true;
      const attempts = this.scheduled.get(envelope.id) ?? [];
      this.scheduled.delete(envelope.id);
      for (const id of attempts) this.options.attention.settle?.(id, { outcome: 'interrupted' });
      return false;
    };
  }
  event(event: LiveEvent): void {
    if (
      event.type === 'transportRenewed' &&
      (event.phase === 'failed' || this.options.live.capabilities.resume !== 'supported')
    )
      this.awaiting.clear();
    this.observeSpeech(event);
    if (event.type === 'injectAck') this.acknowledge(event.id);
    if (event.type === 'injectSent') this.transportSent(event);
    if (
      event.type === 'outputEnded' &&
      this.options.live.capabilities.contextInjection === 'unacknowledged'
    )
      this.ended();
    if (event.type === 'closed') this.disconnected();
    if (this.answerFailed(event)) this.release();
  }
  private transportSent(event: Extract<LiveEvent, { type: 'injectSent' }>): void {
    for (const id of event.ids) {
      const attempts = this.scheduled.get(id) ?? [];
      this.scheduled.delete(id);
      const [first, ...others] = attempts;
      if (first && event.mode === 'spoken') {
        this.current = { id: first, others, pending: undefined };
      }
      for (const attempt of attempts)
        this.options.attention.settle?.(attempt, { outcome: 'accepted' });
    }
  }
  private acknowledge(id: string): void {
    const attempts = this.awaiting.get(id) ?? [];
    this.awaiting.delete(id);
    if (this.current?.pending === id) this.current.pending = undefined;
    for (const attempt of attempts)
      this.options.attention.settle?.(attempt, { outcome: 'accepted' });
  }
  private observeSpeech(event: LiveEvent): void {
    if (isSpeech(event)) this.answered = true;
  }
  /**
   * A rejected command, or a failed or cancelled answer, ends the handoff at once. A late
   * status of an earlier response, such as the one the user just interrupted, does not.
   */
  private answerFailed(event: LiveEvent): boolean {
    if (event.type === 'error') return !event.injectionId;
    if (event.type !== 'providerEvent') return false;
    const id = event.responseId;
    if (id) {
      if (this.open && this.answerId === undefined && !this.seen.has(id)) this.answerId = id;
      this.seen.add(id);
    }
    return failedResponses.includes(event.status ?? '') && (!id || id === this.answerId);
  }
  /** True while a handed-off item has not ended or is still waiting for its transport. */
  get open(): boolean {
    return this.current !== undefined || this.scheduled.size > 0;
  }
  /**
   * Called on every idle tick. The queue is held from the handoff until the provider's answer
   * has run, and the pause after it frees the queue; no timer. An item that was never sent has
   * no answer to wait for.
   */
  idle(working: boolean, atPause: () => boolean): void {
    if (!this.open) return;
    if (working) this.answered = true;
    else if ((this.current === undefined || this.answered) && atPause()) this.release();
  }
  /** End the open item and any item that never got sent. */
  release(): void {
    const pending = [...this.scheduled.values()].flat();
    this.scheduled.clear();
    for (const id of pending) this.options.attention.settle?.(id, { outcome: 'ended' });
    this.ended();
  }
  /** The output of the handed-off item is over. An accepted item counts as spoken. */
  ended(): void {
    const current = this.current;
    this.current = undefined;
    this.answered = false;
    this.answerId = undefined;
    if (current)
      for (const id of [current.id, ...current.others])
        this.options.attention.settle?.(id, { outcome: 'ended' });
  }
  disconnected(preserveRead = false): void {
    this.seen.clear();
    if (!preserveRead) this.awaiting.clear();
    this.release();
  }
  interrupt(reason?: 'speech' | 'manual' | 'device'): void {
    const current = this.current;
    this.current = undefined;
    this.pendingStop = reason === 'speech' && current ? [current.id, ...current.others] : undefined;
    if (current)
      for (const id of [current.id, ...current.others])
        this.options.attention.settle?.(id, {
          outcome: 'interrupted',
          // Unconfirmed speech may be noise: the item stays blocked in this call until confirmed.
          ...(reason === 'speech' ? { spoken: true as const } : {}),
          ...(reason === 'manual' ? { interruptionReason: reason } : {}),
        });
  }
  confirmInterruption(): void {
    if (this.pendingStop)
      for (const id of this.pendingStop)
        this.options.attention.settle?.(id, {
          outcome: 'interrupted',
          interruptionReason: 'speech',
        });
    this.pendingStop = undefined;
  }
  abandonInterruption(): void {
    this.pendingStop = undefined;
  }
}

function isSpeech(event: LiveEvent): boolean {
  return (
    event.type === 'outputStarted' ||
    event.type === 'outputActivity' ||
    (event.type === 'audio' && event.audio.length > 0) ||
    (event.type === 'transcript' && event.role === 'assistant' && event.text.trim().length > 0)
  );
}

/** Fallback for attention integrations without durable delivery attempts. */
export function injectAttentionSnapshot(
  o: {
    store: Store;
    id: SessionId;
    live: LiveAdapter;
    profile: RuntimeConfig['profile'];
    attention?: AttentionSignal;
  },
  priority: 'now' | 'pause' | 'silent',
): boolean {
  const snapshot = o.attention?.snapshot();
  if (!snapshot?.count) return false;
  const now = o.store.voice.now();
  const envelope = externalEnvelope(o.store, o.id, {
    source: 'attention',
    kind: 'state',
    id: `attention_${now}`,
    time: new Date(now).toISOString(),
    text: snapshot.summary,
  });
  if (o.live.inject(envelope, 'silent') === false) return false;
  const template = o.profile.strings['attention'];
  if (priority !== 'silent' && template)
    o.live.inject(profileText(template.replaceAll('{count}', String(snapshot.count))), 'spoken');
  return true;
}
