import { requestId, taskNotice } from './delivery-content';
import type { MessageModelReadPort, MessageTaskNoticePort } from './ports';
import { InputError, parseId } from '../contracts';
import type {
  AttentionDelivery,
  AttentionItem,
  DeliveryReceipt,
  MessageView,
  MessageId,
  AttemptData,
} from '../contracts';
import type { Messages } from './messages';
import { askMessageForRequest } from './identity';
import { DeliveryReceipts } from './receipts';
import { jsonObject } from '../json';
import { externalEnvelope } from '../envelope';
import { parsePendingInput } from '../validation';
import {
  currentCallMessage,
  liveCallNotice,
  nextCallMessage,
  obsoleteProgress,
  deliverySuppressed,
  currentAttempts,
} from './relevance';

/** One durable delivery batch at a time. The model accepts it or the user interrupts it. */
export class MessageDelivery implements AttentionDelivery {
  private readonly receipts: DeliveryReceipts;
  private readonly offeredStandalone = new Set<MessageId>();

  constructor(
    private readonly messages: Messages,
    modelRead: MessageModelReadPort,
    private readonly taskNotices: MessageTaskNoticePort,
  ) {
    this.receipts = new DeliveryReceipts(messages, modelRead, taskNotices);
    this.close();
  }
  take(priority: 'now' | 'pause' | 'silent'): AttentionItem | undefined {
    const { store, sessionId, clock } = this.messages.ports;
    const claimed = store.transaction(() => this.claim(priority));
    if (!claimed) return;
    const { view, batch, attempts } = claimed;
    const time = clock.now();
    const text = this.spokenText(view);
    const envelope = externalEnvelope(store, sessionId, {
      id: attempts[0]!,
      source: view.details.sender,
      kind:
        batch.length > 1 || view.details.originId?.startsWith('task_')
          ? 'task_notice'
          : view.details.type,
      time,
      text: view.details.originId?.startsWith('task_')
        ? JSON.stringify(
            batch.length === 1
              ? taskNotice(view)
              : {
                  count: batch.length,
                  states: batch
                    .map((item) => taskNotice(item).state)
                    .reduce((counts: { [key: string]: number }, state) => {
                      const key = String(state);
                      counts[key] = (counts[key] ?? 0) + 1;
                      return counts;
                    }, {}),
                },
          )
        : JSON.stringify({
            ...store.modelHistory.quoteMessage(view.message.id, text, view.details, view.validity),
            options: view.details.options ?? [],
            requestId: requestId(view) ?? null,
          }),
    });
    return {
      attemptId: attempts[0]!,
      additionalAttemptIds: attempts.slice(1),
      envelope,
      mode: view.details.priority === 'silent' ? 'silent' : 'spoken',
      ...(view.validity && {
        isCurrent: () => this.messages.get(view.message.id).validity === 'current',
      }),
    };
  }
  /**
   * One result path: a Task result that the model already holds in its silent context is only
   * pointed to. Without that context, whether unsupported or never accepted, the full text speaks.
   */
  private spokenText(view: MessageView): string {
    const { store, sessionId } = this.messages.ports;
    const origin = view.details.originId;
    if (!origin?.startsWith('call_')) return view.details.text;
    // A result that was just written may not have reached the silent context yet.
    store.voice.offerResults();
    if (!store.voice.holdsResult(origin, store.session(sessionId).providerGen)) {
      store.voice.markResultSpoken(origin);
      return view.details.text;
    }
    return `A reply from ${view.details.sender} has arrived. It is already in your context.`;
  }
  private claim(priority: 'now' | 'pause' | 'silent') {
    const { store, sessionId } = this.messages.ports;
    if (store.pendingDelivery(sessionId).length) return;
    this.materialize();
    const eligible = this.messages
      .list('queued')
      .filter(
        (view) =>
          ((this.messages.ports.betweenCallMessagesSpoken?.() !== false &&
            nextCallMessage(store, sessionId, view.details)) ||
            (view.details.standalone
              ? this.offeredStandalone.has(view.message.id) ||
                liveCallNotice(store, sessionId, view.details)
              : currentCallMessage(store, sessionId, view.details))) &&
          this.eligible(view, priority),
      );
    const view = eligible[0];
    if (!view) return;
    const batch = view.details.originId?.startsWith('task_')
      ? eligible.filter((item) => item.details.originId?.startsWith('task_'))
      : [view];
    return { view, batch, attempts: batch.map((item) => this.begin(item)) };
  }
  defer(id: string | null): { deferred: number } {
    const { store, sessionId } = this.messages.ports;
    return store.transaction(() => {
      if (id === null) this.materialize();
      else if (store.record(parseId('msg', id))?.sessionId !== sessionId)
        throw new InputError('No open spoken message with that ID');
      const views = id === null ? this.messages.list('open') : [this.messages.get(id)];
      const open = views.filter(
        (view) =>
          view.details.priority !== 'silent' &&
          (view.validity ?? 'current') === 'current' &&
          this.requestStillOpen(view) &&
          !this.messages.terminal(view.message),
      );
      if (id !== null && !open.length) throw new InputError('No open spoken message with that ID');
      for (const view of open) {
        if (view.details.deferred) continue;
        view.details.deferred = true;
        this.offeredStandalone.delete(view.message.id);
        this.messages.save(view, view.message.state);
      }
      return { deferred: open.length };
    });
  }
  resume(): { scheduled: number } {
    const { store, attention } = this.messages.ports;
    const scheduled = store.transaction(() => {
      const deferred = this.messages.list('open').filter((view) => view.details.deferred);
      let count = 0;
      for (const view of deferred) {
        if ((view.validity ?? 'current') !== 'current') continue;
        if (obsoleteProgress(store, view.message, view.details)) continue;
        if (!this.requestStillOpen(view)) {
          this.messages.save(view, 'withdrawn');
          continue;
        }
        delete view.details.deferred;
        const earlier = view.attempts.at(-1);
        if (earlier) view.details.resumedAfter = earlier.id;
        const { callId } = store.voice.callState(view.message.sessionId);
        if (callId) view.details.callId = callId;
        this.messages.save(view, 'queued');
        if (!view.details.standalone) count++;
      }
      return count + this.offerStandalone();
    });
    if (scheduled) attention.ready('pause');
    return { scheduled };
  }
  endCall(): void {
    this.offeredStandalone.clear();
  }
  private offerStandalone(): number {
    const queued = this.messages
      .list('queued')
      .filter(
        (view) =>
          view.details.standalone &&
          !this.offeredStandalone.has(view.message.id) &&
          this.eligible(view, 'pause'),
      );
    for (const { message } of queued) this.offeredStandalone.add(message.id);
    return queued.length;
  }
  private requestStillOpen(view: MessageView): boolean {
    const id = requestId(view);
    return id === undefined || this.messages.ports.store.record(id)?.state === 'open';
  }
  private begin(view: MessageView): string {
    const { store, sessionId, ids, clock } = this.messages.ports;
    const attemptId = parseId('att', ids.next('att'));
    const { providerGen, playbackEpoch } = store.session(sessionId);
    const details: AttemptData = {
      messageId: view.message.id,
      callId: store.voice.callId(sessionId),
      providerGen,
      playbackEpoch,
      createdAt: clock.now(),
    };
    store.putRecord({ id: attemptId, sessionId, state: 'pending', data: details });
    return attemptId;
  }
  private eligible(view: MessageView, priority: string): boolean {
    if ((view.validity ?? 'current') !== 'current') return false;
    if (!this.requestStillOpen(view)) {
      if (!this.messages.terminal(view.message)) this.messages.save(view, 'withdrawn');
      return false;
    }
    const { store, sessionId } = this.messages.ports;
    if (obsoleteProgress(store, view.message, view.details)) return false;
    const callId = store.voice.callId(sessionId);
    const toolResult = view.details.originId?.startsWith('call_');
    const mayHaveAnnounced =
      toolResult &&
      currentAttempts(view.attempts, view.details).some(({ data }) => data.accepted || data.spoken);
    if (mayHaveAnnounced || deliverySuppressed(view.attempts, view.details, callId)) {
      store.mutate(`delivery:${sessionId}`, `${view.message.id}:${callId}`, '', () => {
        store.recordEvent(sessionId, 'delivery.suppressed', {
          messageId: view.message.id,
          callId,
          reason: 'previous_attempt',
          attempts: view.attempts.length,
        });
        return true;
      });
      return false;
    }
    return (
      view.message.state === 'queued' &&
      (view.details.priority === priority ||
        (priority === 'pause' && ['now', 'silent'].includes(view.details.priority)))
    );
  }
  settle(id: string, receipt: DeliveryReceipt): void {
    this.receipts.settle(id, receipt);
  }
  private materialize(): void {
    const { store, sessionId } = this.messages.ports;
    const { callId, previousCallId } = store.voice.callState(sessionId);
    for (const record of store.openRequests(sessionId)) {
      if (askMessageForRequest(store, record)) continue;
      const { input: rawInput, callId: requestCallId } = jsonObject(record.data);
      if (previousCallId !== '' && (requestCallId ?? '') !== callId) continue;
      let input;
      try {
        input = parsePendingInput(rawInput);
      } catch {
        store.recordEvent(sessionId, 'request.announcement_invalid', { requestId: record.id });
        continue;
      }
      this.messages.announcement(record.id, input.source, JSON.stringify(input), {
        kind: 'input_request',
        text: input.question.trim() || 'Input requested.',
        requestId: input.requestId,
        ...(input.taskId ? { taskId: input.taskId } : {}),
      });
    }
    const started = store.voice.transcriptStart(sessionId);
    for (const record of store.pendingNotices(sessionId)) {
      const updatedAt = record.data['updatedAt'] ?? record.data.finishedAt;
      if (
        previousCallId !== '' &&
        started &&
        (typeof updatedAt !== 'string' || updatedAt <= started.time)
      )
        continue;
      this.messages.announcement(record.id, 'agent', this.taskNotices.text(record), {
        kind: 'task_notice',
        text: `Agent task (${record.data.title}): ${record.state.replaceAll('_', ' ')}.`,
        taskId: parseId('task', record.id),
      });
    }
  }
  close(): void {
    const { store, sessionId } = this.messages.ports;
    for (const attempt of store.pendingDelivery(sessionId))
      this.settle(attempt.id, { outcome: 'ended' });
  }
}
