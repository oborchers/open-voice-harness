import { parseId } from '../contracts';
import type { Attempt, AttemptData, DeliveryReceipt, MessageView } from '../contracts';
import type { MessageStatePort, MessageModelReadPort } from './ports';
import { currentAttempts } from './relevance';

/**
 * Three delivery stages: handed off (pending), accepted by the model, interrupted.
 * An attempt that ends on its own carries the `spoken` mark, which blocks a repeat in that call.
 */
export class DeliveryReceipts {
  constructor(
    private readonly messages: MessageStatePort,
    private readonly modelRead: MessageModelReadPort,
  ) {}
  settle(id: string, receipt: DeliveryReceipt): void {
    const { store, sessionId } = this.messages.ports;
    const attempt = store.record(parseId('att', id)) as Attempt | undefined;
    if (!attempt || attempt.sessionId !== sessionId) return;
    if (receipt.outcome === 'accepted') this.accepted(attempt);
    else if (receipt.outcome === 'ended') this.ended(attempt);
    else this.interrupted(attempt, receipt);
  }
  private accepted(attempt: Attempt): void {
    const { store, sessionId } = this.messages.ports;
    const view = this.messages.get(attempt.data.messageId);
    // A read belongs to the handed-off revision, independent of later interruptions.
    // Never carry it into another call or provider.
    // An attempt from before a resume no longer counts.
    const counts = currentAttempts(view.attempts, view.details).some(({ id }) => id === attempt.id);
    const providerCurrent =
      store.accepts(sessionId, { providerGen: attempt.data.providerGen }) &&
      attempt.data.callId === store.voice.callId(sessionId);
    const sameConnection = counts && providerCurrent;
    if (sameConnection) this.modelRead.modelMessageRead(sessionId, view);
    // An acknowledgement that follows the end of an unacknowledged output still completes it.
    const late =
      attempt.state === 'interrupted' && attempt.data.spoken && !attempt.data.interruptionReason;
    if (attempt.state !== 'pending' && !late) {
      // The model took an interrupted item: remember it, keep the interruption and its retry.
      if (sameConnection && !attempt.data.accepted)
        store.putRecord({ ...attempt, data: { ...attempt.data, accepted: true } });
      return;
    }
    if (!providerCurrent) {
      if (!late) this.finish(attempt, attempt.data, view, 'interrupted');
      return;
    }
    if (late) {
      this.finish(attempt, { ...attempt.data, accepted: true }, view, 'accepted');
      return;
    }
    const data = { ...attempt.data, accepted: true as const };
    // Silent context is done when the model has it. A spoken item is done when its output ends.
    if (view.details.priority === 'silent') this.finish(attempt, data, view, 'accepted');
    else store.putRecord({ ...attempt, data });
  }
  private ended(attempt: Attempt): void {
    if (attempt.state !== 'pending') return;
    const data = { ...attempt.data, spoken: true as const };
    const view = this.messages.get(data.messageId);
    this.finish(attempt, data, view, data.accepted ? 'accepted' : 'interrupted');
  }
  private interrupted(attempt: Attempt, receipt: DeliveryReceipt): void {
    // A confirmed reason may follow an unconfirmed interruption of the same attempt.
    const confirms =
      receipt.interruptionReason &&
      !attempt.data.interruptionReason &&
      attempt.state === 'interrupted';
    if (attempt.state !== 'pending' && !confirms) return;
    const data: AttemptData = { ...attempt.data };
    // A confirmed reason ends the block: speech was real, so one new attempt may follow.
    if (receipt.interruptionReason) {
      data.interruptionReason = receipt.interruptionReason;
      delete data.spoken;
    }
    if (receipt.spoken) data.spoken = true;
    this.finish(attempt, data, this.messages.get(data.messageId), 'interrupted');
  }
  private finish(
    attempt: Attempt,
    data: AttemptData,
    view: MessageView,
    state: Attempt['state'],
  ): void {
    const { store, attention } = this.messages.ports;
    // Both records and their events commit before the next injection can start.
    store.transaction(() => {
      store.putRecord({ ...attempt, state, data });
      store.recordEvent(attempt.sessionId, 'delivery.finished', {
        attemptId: attempt.id,
        messageId: data.messageId,
        callId: data.callId,
        state,
      });
      const resumed = !currentAttempts(view.attempts, view.details).some(
        ({ id }) => id === attempt.id,
      );
      // A late receipt never takes back what the model already accepted, else the item repeats.
      const accepted = this.messages.get(data.messageId).message.state === 'accepted';
      const keep = state === 'interrupted' && accepted;
      if (!resumed && !keep && !this.messages.terminal(view.message) && !view.details.deferred)
        this.messages.save(view, state === 'accepted' ? 'accepted' : 'queued');
      if (state === 'accepted' && !resumed && view.details.originId?.startsWith('task_')) {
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
}
