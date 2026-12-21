import type { Store } from '@ovh/core';
import { externalEnvelope, profileText } from '@ovh/core';
import type {
  AttentionSignal,
  Scheduler,
  RuntimeConfig,
  SessionId,
  AttentionItem,
  LiveAdapter,
  LiveEvent,
  PlaybackProgress,
} from '@ovh/core/contracts';

/** A handed-off item that gets no playback evidence for this long ends as uncertain. */
const evidenceTimeoutMs = 20000;

/** Correlate all append acknowledgements with one durable delivery attempt. */
export class AttentionPlayback {
  private current: { id: string; others: string[]; pending: string | undefined } | undefined;
  private readonly scheduled = new Map<string, string[]>();
  private readonly unread = new Map<string, { attempts: string[]; speech: number }>();
  private speech = 0;
  private lastSpeechAt: number | undefined;
  private pendingStop: string[] | undefined;
  private expiry: (() => void) | undefined;
  constructor(
    private readonly options: {
      attention: AttentionSignal;
      live: LiveAdapter;
      scheduler?: Scheduler | undefined;
      /** True while output is audible. The evidence wait never ends during playback. */
      playing?: (() => boolean) | undefined;
      now?: () => number;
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
    else {
      this.current = { id: item.attemptId, others, pending: item.envelope.id };
      this.trackRead(item.envelope.id, [item.attemptId, ...others]);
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
      this.unread.delete(item.envelope.id);
      for (const id of [item.attemptId, ...others])
        o.attention.settle?.(id, { outcome: 'uncertain' });
    }
    this.arm();
    return true;
  }
  /**
   * One handed-off item blocks every later delivery until it settles. A lost acknowledgement, a
   * rejected command or a model that stays silent must not hold the queue for the whole call.
   */
  private arm(): void {
    const { scheduler, playing } = this.options;
    if (!scheduler || !this.current) return;
    this.expiry?.();
    this.expiry = scheduler.after(evidenceTimeoutMs, () => {
      this.expiry = undefined;
      if (playing?.()) this.arm();
      else this.ended();
    });
  }
  private disarm(): void {
    this.expiry?.();
    this.expiry = undefined;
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
      this.unread.clear();
    this.observeSpeech(event);
    if (event.type === 'injectAck') this.acknowledge(event.id);
    if (event.type === 'injectSent') this.transportSent(event);
    if (
      event.type === 'outputEnded' &&
      this.options.live.capabilities.contextInjection === 'unacknowledged'
    )
      this.ended();
    if (event.type === 'closed') this.disconnected();
    if (!this.current) return;
    if (
      event.type === 'deliveryEvidence' &&
      event.attemptId === this.current.id &&
      !this.current.others.length
    ) {
      this.disarm();
      this.settle({ outcome: 'attributed', evidence: event.evidence });
    }
  }
  private transportSent(event: Extract<LiveEvent, { type: 'injectSent' }>): void {
    for (const id of event.ids) {
      const attempts = this.scheduled.get(id) ?? [];
      this.scheduled.delete(id);
      if (attempts.length) this.trackRead(id, attempts);
      const [first, ...others] = attempts;
      if (first && event.mode === 'spoken') {
        this.current = { id: first, others, pending: undefined };
        this.arm();
      }
      for (const attempt of attempts)
        this.options.attention.settle?.(attempt, { outcome: 'transportAccepted' });
    }
  }
  private trackRead(id: string, attempts: string[]): void {
    this.unread.set(id, { attempts, speech: this.speech });
  }
  private acknowledge(id: string): void {
    const attempts = this.unread.get(id)?.attempts;
    this.unread.delete(id);
    if (this.current?.pending === id) {
      this.current.pending = undefined;
      this.settle({ outcome: 'accepted' });
    } else
      for (const attempt of attempts ?? [])
        this.options.attention.settle?.(attempt, { outcome: 'modelRead' });
  }
  private observeSpeech(event: LiveEvent): void {
    if (event.type === 'outputEnded') this.lastSpeechAt = undefined;
    if (!isSpeech(event)) return;
    this.arm();
    const now = this.options.now?.() ?? Date.now();
    // GPT-Live has no speech-end event. Match its existing one-second quiet
    // boundary, measured from the last fragment, never from the injection.
    if (this.lastSpeechAt === undefined || now - this.lastSpeechAt >= 1000) this.speech++;
    this.lastSpeechAt = now;
    for (const [id, handoff] of this.unread) {
      if (handoff.speech >= this.speech) continue;
      this.unread.delete(id);
      for (const attempt of handoff.attempts)
        this.options.attention.settle?.(attempt, { outcome: 'modelRead' });
    }
  }
  receipt(progress: PlaybackProgress): void {
    // Playback is evidenced. Its end is decided by the playback itself, not by this wait.
    this.disarm();
    this.settle({ outcome: 'played', progress });
  }
  ended(): void {
    this.disarm();
    const current = this.current;
    this.current = undefined;
    if (current)
      for (const id of [current.id, ...current.others])
        this.options.attention.settle?.(id, { outcome: 'uncertain' });
  }
  disconnected(preserveRead = false): void {
    if (!preserveRead) {
      this.unread.clear();
      this.lastSpeechAt = undefined;
    }
    const pending = [...this.scheduled.values()].flat();
    this.scheduled.clear();
    for (const id of pending) this.options.attention.settle?.(id, { outcome: 'uncertain' });
    this.ended();
  }
  interrupt(reason?: 'speech' | 'manual' | 'device'): void {
    this.disarm();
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

function isSpeech(event: LiveEvent): boolean {
  return (
    event.type === 'outputStarted' ||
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
