import { externalEnvelope } from '@ovh/core';
import type { Store } from '@ovh/core';
import type {
  AttentionSignal,
  ExternalEnvelope,
  LiveAdapter,
  LiveEvent,
  PlaybackProgress,
  SessionId,
} from '@ovh/core/contracts';

/** Correlate all append acknowledgements with one durable delivery attempt. */
export class AttentionPlayback {
  private current: { id: string; pending: Set<string> } | undefined;
  private pendingStop: string | undefined;
  constructor(
    private readonly options: {
      attention: AttentionSignal;
      store: Store;
      id: SessionId;
      live: LiveAdapter;
    },
  ) {}
  inject(priority: 'now' | 'pause' | 'silent'): boolean {
    const o = this.options,
      item = o.attention.take?.(priority);
    if (!item) return false;
    const parts = this.parts(item.envelope);
    this.current = { id: item.attemptId, pending: new Set(parts.map((part) => part.id)) };
    try {
      for (const part of parts) o.live.inject(part, item.mode);
    } catch {
      this.settle({ outcome: 'uncertain' });
    }
    return true;
  }
  private parts(envelope: ExternalEnvelope): ExternalEnvelope[] {
    const o = this.options;
    const parts: ExternalEnvelope[] = [];
    let chunk = '';
    const part = (text: string) => ({ ...envelope, id: `${envelope.id}_${parts.length}`, text });
    const size = (text: string) =>
      new TextEncoder().encode(JSON.stringify({ external: part(text) })).length;
    for (const character of envelope.text) {
      if (chunk && size(chunk + character) > 500) {
        parts.push(externalEnvelope(o.store, o.id, part(chunk)));
        chunk = '';
      }
      chunk += character;
    }
    parts.push(externalEnvelope(o.store, o.id, part(chunk)));
    return parts;
  }
  event(event: LiveEvent): void {
    if (!this.current) return;
    if (
      event.type === 'injectAck' &&
      this.current.pending.delete(event.id) &&
      !this.current.pending.size
    )
      this.settle({ outcome: 'accepted' });
    if (event.type === 'deliveryEvidence' && event.attemptId === this.current.id)
      this.settle({ outcome: 'attributed', evidence: event.evidence });
  }
  receipt(progress: PlaybackProgress): void {
    this.settle({ outcome: 'played', progress });
  }
  interrupt(reason?: 'speech' | 'manual' | 'device'): void {
    const current = this.current;
    this.current = undefined;
    this.pendingStop = reason === 'speech' ? current?.id : undefined;
    if (current)
      this.options.attention.settle?.(current.id, {
        outcome: reason === 'speech' ? 'uncertain' : 'interrupted',
        ...(reason === 'manual' ? { interruptionReason: reason } : {}),
      });
  }
  confirmInterruption(): void {
    if (this.pendingStop)
      this.options.attention.settle?.(this.pendingStop, {
        outcome: 'interrupted',
        interruptionReason: 'speech',
      });
    this.pendingStop = undefined;
  }
  abandonInterruption(): void {
    this.pendingStop = undefined;
  }
  private settle(receipt: import('@ovh/core/contracts').DeliveryReceipt): void {
    if (this.current) this.options.attention.settle?.(this.current.id, receipt);
  }
}
