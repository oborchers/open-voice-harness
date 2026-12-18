import { InputError, parseId } from './contracts';
import type {
  AttentionDelivery,
  AttentionItem,
  DeliveryReceipt,
  MessageView,
  MessageId,
  AttemptData,
  Attempt,
  Task,
} from './contracts';
import type { Messages } from './messages';
import { askMessageForRequest } from './messages';
import { jsonObject } from './json';
import { externalEnvelope } from './envelope';
import { parsePendingInput } from './validation';
import { currentCallMessage, obsoleteProgress } from './message-relevance';

/** One durable delivery batch at a time; missing attribution can never become heard. */
export class MessageDelivery implements AttentionDelivery {
  private readonly offeredStandalone = new Set<MessageId>();

  constructor(private readonly messages: Messages) {
    this.close();
  }
  take(priority: 'now' | 'pause' | 'silent'): AttentionItem | undefined {
    const { store, sessionId, clock } = this.messages.ports;
    const claimed = store.transaction(() => this.claim(priority));
    if (!claimed) return;
    const { view, batch, attempts } = claimed;
    const time = clock.now();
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
            ...store.conversations.modelHistory.quoteMessage(
              view.message.id,
              view.details.text,
              view.details,
              view.validity,
            ),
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
  private claim(priority: 'now' | 'pause' | 'silent') {
    const { store, sessionId } = this.messages.ports;
    if (store.pendingDelivery(sessionId).length) return;
    this.materialize();
    const eligible = this.messages
      .list('queued')
      .filter(
        (view) =>
          (view.details.standalone
            ? this.offeredStandalone.has(view.message.id)
            : currentCallMessage(store, sessionId, view.details)) && this.eligible(view, priority),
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
        for (const attempt of view.attempts) {
          if (!attempt.data.beforeResume)
            store.putRecord({ ...attempt, data: { ...attempt.data, beforeResume: true } });
        }
        delete view.details.deferred;
        view.details.deliveryCallGen = store.voice.deliveryGeneration(view.message.sessionId);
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
    const { clientGen, providerGen, playbackEpoch } = store.session(sessionId);
    const details: AttemptData = {
      messageId: view.message.id,
      callGen: store.voice.callGeneration(sessionId),
      clientGen,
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
    const callGen = store.voice.callGeneration(sessionId);
    const toolResult = view.details.originId?.startsWith('call_');
    const mayHaveAnnounced =
      toolResult &&
      view.attempts.some(
        ({ state, data }) =>
          !data.beforeResume && (data.accepted || data.transportAccepted || state === 'uncertain'),
      );
    if (mayHaveAnnounced || deliverySuppressed(view.attempts, callGen)) {
      store.mutate(`delivery:${sessionId}`, `${view.message.id}:${callGen}`, '', () => {
        store.recordEvent(sessionId, 'delivery.suppressed', {
          messageId: view.message.id,
          callGen,
          reason: 'previous_attempt_or_unknown_hearing',
          attempts: view.attempts.length,
        });
        return true;
      });
      return false;
    }
    return (
      ['queued', 'uncertain'].includes(view.message.state) &&
      (view.details.priority === priority ||
        (priority === 'pause' && ['now', 'silent'].includes(view.details.priority)))
    );
  }
  settle(id: string, receipt: DeliveryReceipt): void {
    const { store, sessionId } = this.messages.ports;
    const attempt = store.record(parseId('att', id)) as Attempt | undefined;
    if (!attempt || attempt.sessionId !== sessionId) return;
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
    outcome: Exclude<DeliveryReceipt['outcome'], 'transportAccepted'>,
  ): void {
    switch (outcome) {
      case 'interrupted':
      case 'uncertain':
        this.finish(attempt, data, view, outcome);
        break;
      case 'accepted':
        if (view.details.priority === 'silent')
          this.finish(attempt, data, view, 'context_accepted');
        else this.evidence(attempt, { ...data, accepted: true }, view);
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
    p: import('./contracts').PlaybackProgress,
  ): void {
    if (p.status === 'interrupted' || p.state === 'interrupted' || p.discarded > 0)
      this.finish(attempt, data, view, 'interrupted');
    else if (p.state !== 'running' || p.missing > 0 || p.concealed > 0)
      this.finish(attempt, data, view, 'uncertain');
    else this.evidence(attempt, { ...data, progress: p }, view);
  }
  private proven(data: AttemptData, p: import('./contracts').PlaybackProgress): boolean {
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
      this.presented(attempt, data, view, state);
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
  /** A spoken notice that began playing presents the result, even when playback ended early. */
  private presented(
    attempt: Attempt,
    data: AttemptData,
    view: MessageView,
    state: 'heard' | 'context_accepted' | 'interrupted' | 'uncertain',
  ): void {
    const { store } = this.messages.ports;
    const origin = view.details.originId;
    if (
      state === 'context_accepted' ||
      data.beforeResume ||
      view.details.priority === 'silent' ||
      !(origin?.startsWith('task_') || origin?.startsWith('call_')) ||
      !(state === 'heard' || data.accepted === true) ||
      !store.resultReading.spokeSince(attempt.sessionId, data.createdAt) ||
      // Spoken into a muted speaker is not read.
      store.resultReading.silencedSince(attempt.sessionId, data.createdAt)
    )
      return;
    const changed = origin.startsWith('task_')
      ? store.resultReading.markRead(attempt.sessionId, parseId('task', origin))
      : store.resultReading.markToolReplyRead(
          attempt.sessionId,
          parseId('call', origin),
          view.message.id,
        );
    if (changed) store.recordEvent(attempt.sessionId, 'inbox.changed', {});
  }
  private materialize(): void {
    const { store, sessionId } = this.messages.ports;
    const generation = store.voice.deliveryGeneration(sessionId);
    for (const record of store.openRequests(sessionId)) {
      if (askMessageForRequest(store, record)) continue;
      const { input: rawInput, deliveryCallGen } = jsonObject(record.data);
      if (generation > 1 && deliveryCallGen !== generation) continue;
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
      if (generation > 1 && started && (typeof updatedAt !== 'string' || updatedAt <= started.time))
        continue;
      this.messages.announcement(record.id, 'agent', JSON.stringify(record), {
        kind: 'task_notice',
        text: `Agent task (${record.data.title}): ${record.state.replaceAll('_', ' ')}.`,
        taskId: parseId('task', record.id),
      });
    }
  }
  close(): void {
    const { store, sessionId } = this.messages.ports;
    for (const attempt of store.pendingDelivery(sessionId))
      this.settle(attempt.id, { outcome: 'uncertain' });
  }
}

function generations(value: { clientGen: number; providerGen: number; playbackEpoch: number }) {
  return {
    clientGen: value.clientGen,
    providerGen: value.providerGen,
    playbackEpoch: value.playbackEpoch,
  };
}

function semanticProof(e: import('./contracts').DeliveryEvidence): boolean {
  return (
    e.accepted &&
    e.attribution === 'observed' &&
    e.endConfirmed &&
    e.deviceKnown &&
    e.uninterrupted &&
    e.end > e.start
  );
}

/** Respect explicit stops and confirmed delivery. Retry uncertain hearing on a later call. */
export function deliverySuppressed(attempts: Attempt[], callGen: number): boolean {
  const current = attempts.filter(({ data }) => !data.beforeResume);
  return current.some(
    (attempt, index) =>
      attempt.state === 'heard' ||
      attempt.state === 'context_accepted' ||
      attempt.data.interruptionReason === 'manual' ||
      (attempt.data.interruptionReason === 'speech' && index < current.length - 1) ||
      (attempt.data.callGen === callGen && attempt.state === 'uncertain'),
  );
}

function requestId(view: MessageView): string | undefined {
  return (
    view.details.requestId ??
    (view.details.originId?.startsWith('req_') ? view.details.originId : undefined)
  );
}

function taskNotice(view: MessageView) {
  const task = JSON.parse(view.details.text) as Task;
  const { data } = task;
  return {
    taskId: view.details.originId,
    agent: data.agent,
    title: data.title.slice(0, 80),
    state: task.state,
    ...(typeof data['startError'] === 'string'
      ? { startError: data['startError'].slice(0, 120) }
      : {}),
  };
}
