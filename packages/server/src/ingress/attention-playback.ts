import { profileText } from '@ovh/core';
import type {
  AttentionSignal,
  LiveAdapter,
  LiveEvent,
  PlaybackProgress,
} from '@ovh/core/contracts';

/** Correlate all append acknowledgements with one durable delivery attempt. */
export class AttentionPlayback {
  private current: { id: string; others: string[]; pending: string | undefined } | undefined;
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
    this.current = {
      id: item.attemptId,
      others: item.additionalAttemptIds ?? [],
      pending: item.envelope.id,
    };
    try {
      if (item.envelope.kind === 'task_notice' && o.noticeInstructions)
        o.live.inject(profileText(o.noticeInstructions), 'silent');
      if (o.live.inject(item.envelope, item.mode) === false) this.settle({ outcome: 'uncertain' });
    } catch {
      this.settle({ outcome: 'uncertain' });
    }
    return true;
  }
  event(event: LiveEvent): void {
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
  receipt(progress: PlaybackProgress): void {
    this.settle({ outcome: 'played', progress });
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
