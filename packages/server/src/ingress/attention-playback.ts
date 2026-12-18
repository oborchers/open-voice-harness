import type { Store } from '@ovh/core';
import { externalEnvelope, profileText } from '@ovh/core';
import type {
  AttentionSignal,
  RuntimeConfig,
  SessionId,
  AttentionItem,
  LiveAdapter,
  LiveEvent,
  PlaybackProgress,
} from '@ovh/core/contracts';

/** Correlate all append acknowledgements with one durable delivery attempt. */
export class AttentionPlayback {
  private current: { id: string; others: string[]; pending: string | undefined } | undefined;
  private readonly scheduled = new Map<string, string[]>();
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
    if (o.live.capabilities.contextInjection === 'unacknowledged')
      this.scheduled.set(item.envelope.id, [item.attemptId, ...others]);
    else this.current = { id: item.attemptId, others, pending: item.envelope.id };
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
      for (const id of [item.attemptId, ...others])
        o.attention.settle?.(id, { outcome: 'uncertain' });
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
    if (event.type === 'injectSent') this.transportSent(event);
    if (
      event.type === 'outputEnded' &&
      this.options.live.capabilities.contextInjection === 'unacknowledged'
    )
      this.ended();
    if (event.type === 'closed') this.disconnected();
    if (!this.current) return;
    if (event.type === 'injectAck' && event.id === this.current.pending) {
      this.current.pending = undefined;
      this.settle({ outcome: 'accepted' });
    }
    if (
      event.type === 'deliveryEvidence' &&
      event.attemptId === this.current.id &&
      !this.current.others.length
    )
      this.settle({ outcome: 'attributed', evidence: event.evidence });
  }
  private transportSent(event: Extract<LiveEvent, { type: 'injectSent' }>): void {
    for (const id of event.ids) {
      const attempts = this.scheduled.get(id) ?? [];
      this.scheduled.delete(id);
      const [first, ...others] = attempts;
      if (first && event.mode === 'spoken')
        this.current = { id: first, others, pending: undefined };
      for (const attempt of attempts)
        this.options.attention.settle?.(attempt, { outcome: 'transportAccepted' });
    }
  }
  receipt(progress: PlaybackProgress): void {
    this.settle({ outcome: 'played', progress });
  }
  ended(): void {
    const current = this.current;
    this.current = undefined;
    if (current)
      for (const id of [current.id, ...current.others])
        this.options.attention.settle?.(id, { outcome: 'uncertain' });
  }
  disconnected(): void {
    const pending = [...this.scheduled.values()].flat();
    this.scheduled.clear();
    for (const id of pending) this.options.attention.settle?.(id, { outcome: 'uncertain' });
    this.ended();
  }
  interrupt(reason?: 'speech' | 'manual' | 'device'): void {
    const current = this.current;
    this.current = undefined;
    this.pendingStop = reason === 'speech' && current ? [current.id, ...current.others] : undefined;
    if (current)
      for (const id of [current.id, ...current.others])
        this.options.attention.settle?.(id, {
          outcome: reason === 'speech' ? 'uncertain' : 'interrupted',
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
  private settle(receipt: import('@ovh/core/contracts').DeliveryReceipt): void {
    if (this.current)
      for (const id of [this.current.id, ...this.current.others])
        this.options.attention.settle?.(id, receipt);
  }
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
