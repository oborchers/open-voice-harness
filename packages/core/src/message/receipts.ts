import { parseId } from '../contracts';
import type { Attempt, AttemptData, DeliveryReceipt, MessageView } from '../contracts';
import type { MessageStatePort, MessageModelReadPort } from './ports';

/** Keep model acceptance, playback attribution and completed hearing as separate evidence. */
export class DeliveryReceipts {
  constructor(
    private readonly messages: MessageStatePort,
    private readonly modelRead: MessageModelReadPort,
  ) {}
  settle(id: string, receipt: DeliveryReceipt): void {
    const { store, sessionId } = this.messages.ports;
    const attempt = store.record(parseId('att', id)) as Attempt | undefined;
    if (!attempt || attempt.sessionId !== sessionId) return;
    if (this.readReceipt(attempt, receipt)) return;
    if (receipt.outcome === 'transportAccepted') {
      this.transportAccepted(attempt);
      return;
    }
    if (
      attempt.state !== 'pending' &&
      !(
        receipt.interruptionReason &&
        !attempt.data.interruptionReason &&
        ['uncertain', 'interrupted'].includes(attempt.state)
      )
    )
      return;
    const data = {
      ...attempt.data,
      ...(receipt.interruptionReason ? { interruptionReason: receipt.interruptionReason } : {}),
    };
    const view = this.messages.get(data.messageId);
    if (!store.accepts(sessionId, generations(data))) {
      this.finish(
        attempt,
        data,
        view,
        receipt.outcome === 'uncertain' ? 'uncertain' : 'interrupted',
      );
      return;
    }
    if (receipt.progress && !store.accepts(sessionId, generations(receipt.progress))) return;
    this.apply(attempt, data, view, receipt, receipt.outcome);
  }
  private readReceipt(attempt: Attempt, receipt: DeliveryReceipt): boolean {
    if (receipt.outcome !== 'accepted' && receipt.outcome !== 'modelResponded') return false;
    const { store, sessionId } = this.messages.ports;
    // A read belongs to the handed-off revision, independent of playback epochs
    // and terminal delivery states. Never carry it into another call or provider.
    if (
      attempt.data.callGen === store.voice.callGeneration(sessionId) &&
      store.accepts(sessionId, { providerGen: attempt.data.providerGen })
    )
      this.modelRead.modelMessageRead(sessionId, this.messages.get(attempt.data.messageId));
    return receipt.outcome === 'modelResponded';
  }
  private transportAccepted(attempt: Attempt): void {
    const { store, sessionId } = this.messages.ports;
    if (!store.accepts(sessionId, { providerGen: attempt.data.providerGen })) return;
    const data = { ...attempt.data, transportAccepted: true };
    if (attempt.state === 'pending')
      this.finish(attempt, data, this.messages.get(data.messageId), 'uncertain');
    else if (attempt.state === 'uncertain') store.putRecord({ ...attempt, data });
  }
  private apply(
    attempt: Attempt,
    data: AttemptData,
    view: MessageView,
    receipt: DeliveryReceipt,
    outcome: Exclude<DeliveryReceipt['outcome'], 'transportAccepted' | 'modelResponded'>,
  ): void {
    switch (outcome) {
      case 'interrupted':
      case 'uncertain':
        this.finish(attempt, data, view, outcome);
        break;
      case 'accepted':
        this.modelAccepted(attempt, data, view);
        break;
      case 'attributed':
        if (receipt.evidence) this.evidence(attempt, { ...data, evidence: receipt.evidence }, view);
        break;
      case 'played':
        if (receipt.progress) this.played(attempt, data, view, receipt.progress);
        break;
    }
  }
  private played(
    attempt: Attempt,
    data: AttemptData,
    view: MessageView,
    p: import('../contracts').PlaybackProgress,
  ): void {
    if (p.status === 'interrupted' || p.state === 'interrupted' || p.discarded > 0)
      this.finish(attempt, data, view, 'interrupted');
    else if (p.state !== 'running' || p.missing > 0 || p.concealed > 0)
      this.finish(attempt, data, view, 'uncertain');
    else this.evidence(attempt, { ...data, progress: p }, view);
  }
  private proven(data: AttemptData, p: import('../contracts').PlaybackProgress): boolean {
    const e = data.evidence;
    return (
      data.accepted === true &&
      e !== undefined &&
      semanticProof(e) &&
      p.segment === e.segment &&
      p.positionConfidence === 'exact' &&
      (p.samplePosition ?? 0) >= e.end &&
      p.rendered >= e.end &&
      p.received >= e.end &&
      p.evidence?.deviceKnown === true &&
      p.evidence.uninterrupted
    );
  }
  private evidence(attempt: Attempt, data: AttemptData, view: MessageView): void {
    if (data.progress && this.proven(data, data.progress))
      this.finish(attempt, data, view, 'heard');
    else this.messages.ports.store.putRecord({ ...attempt, data });
  }
  private finish(
    attempt: Attempt,
    data: AttemptData,
    view: MessageView,
    state: 'heard' | 'context_accepted' | 'interrupted' | 'uncertain',
  ): void {
    const { store, attention } = this.messages.ports;
    // Both records and their events commit before the next injection can start.
    store.transaction(() => {
      store.putRecord({ ...attempt, state, data });
      store.recordEvent(attempt.sessionId, 'delivery.finished', {
        attemptId: attempt.id,
        messageId: data.messageId,
        callGen: data.callGen,
        state,
      });
      if (!data.beforeResume && !this.messages.terminal(view.message) && !view.details.deferred)
        this.messages.save(
          view,
          state === 'interrupted' ? (data.interruptionReason ? 'uncertain' : 'queued') : state,
        );
      if (state === 'heard' && !data.beforeResume && view.details.originId?.startsWith('task_')) {
        const origin = store.record(view.details.originId);
        if (origin && 'conversationId' in origin && JSON.stringify(origin) === view.details.text)
          store.putRecord({
            ...origin,
            data: { ...origin.data, noticePending: false },
          });
      }
    });
    attention.ready('pause');
  }
  private modelAccepted(attempt: Attempt, data: AttemptData, view: MessageView): void {
    const { store } = this.messages.ports;
    store.transaction(() => {
      if (view.details.priority === 'silent') this.finish(attempt, data, view, 'context_accepted');
      else this.evidence(attempt, { ...data, accepted: true }, view);
    });
  }
}

function generations(value: { clientGen: number; providerGen: number; playbackEpoch: number }) {
  return {
    clientGen: value.clientGen,
    providerGen: value.providerGen,
    playbackEpoch: value.playbackEpoch,
  };
}

function semanticProof(e: import('../contracts').DeliveryEvidence): boolean {
  return (
    e.accepted &&
    e.attribution === 'observed' &&
    e.endConfirmed &&
    e.deviceKnown &&
    e.uninterrupted &&
    e.end > e.start
  );
}
