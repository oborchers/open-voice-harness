import { parseId } from './contracts';
import type {
  AttentionDelivery,
  AttentionItem,
  DeliveryReceipt,
  MessageView,
  AttemptData,
  Attempt,
  Task,
} from './contracts';
import type { Messages } from './messages';
import { askMessageForRequest, jsonObject } from './messages';
import { externalEnvelope } from './envelope';
import { parsePendingInput } from './validation';

/** One durable delivery batch at a time; missing attribution can never become heard. */
export class MessageDelivery implements AttentionDelivery {
  private readonly excluded = new Set<string>();
  private readonly cancel = new Map<string, () => void>();
  constructor(private readonly messages: Messages) {
    for (const record of messages.ports.store.records(messages.ports.sessionId)) {
      if (record.id.startsWith('att_') && record.state === 'pending')
        this.settle(record.id, { outcome: 'uncertain' });
    }
  }
  take(priority: 'now' | 'pause' | 'silent'): AttentionItem | undefined {
    const { store, sessionId, clock } = this.messages.ports;
    if (store.records(sessionId).some((r) => r.id.startsWith('att_') && r.state === 'pending'))
      return;
    this.materialize();
    const eligible = this.messages.list().filter((view) => this.eligible(view, priority));
    const view = eligible[0];
    if (!view) return;
    const batch = view.details.originId?.startsWith('task_')
      ? eligible.filter((item) => item.details.originId?.startsWith('task_'))
      : [view];
    const attempts = batch.map((item) => this.begin(item));
    const envelope = externalEnvelope(store, sessionId, {
      id: attempts[0]!,
      source: view.details.sender,
      kind:
        batch.length > 1 || view.details.originId?.startsWith('task_')
          ? 'task_notice'
          : view.details.type,
      time: clock.now(),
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
            messageId: view.message.id,
            sender: view.details.sender,
            quote: view.details.text,
            options: view.details.options ?? [],
            requestId: view.details.requestId ?? null,
          }),
    });
    return {
      attemptId: attempts[0]!,
      additionalAttemptIds: attempts.slice(1),
      envelope,
      mode: view.details.priority === 'silent' ? 'silent' : 'spoken',
    };
  }
  private begin(view: MessageView): string {
    const { store, sessionId, ids, clock, scheduler } = this.messages.ports;
    const attemptId = parseId('att', ids.next('att'));
    const { clientGen, providerGen, playbackEpoch } = store.snapshot(sessionId).session;
    const details: AttemptData = {
      messageId: view.message.id,
      callGen: store.voice.callGeneration(sessionId),
      clientGen,
      providerGen,
      playbackEpoch,
      createdAt: clock.now(),
    };
    store.putRecord({ id: attemptId, sessionId, state: 'pending', data: details });
    this.cancel.set(
      attemptId,
      scheduler.after(15000, () => {
        store.recordEvent(sessionId, 'delivery.deadline', {
          attemptId,
          messageId: view.message.id,
          reason: 'hearing_unknown',
        });
        this.settle(attemptId, { outcome: 'uncertain' });
      }),
    );
    return attemptId;
  }
  private eligible(view: MessageView, priority: string): boolean {
    if (
      view.details.originId?.startsWith('req_') &&
      this.messages.ports.store.record(view.details.originId)?.state !== 'open'
    ) {
      if (!this.messages.terminal(view.message)) this.messages.save(view, 'withdrawn');
      return false;
    }
    const callGen = this.messages.ports.store.voice.callGeneration(this.messages.ports.sessionId);
    if (deliverySuppressed(view.attempts, callGen)) {
      const key = `${view.message.id}:${callGen}`;
      if (!this.excluded.has(key)) {
        this.excluded.add(key);
        this.messages.ports.store.recordEvent(
          this.messages.ports.sessionId,
          'delivery.suppressed',
          {
            messageId: view.message.id,
            callGen,
            reason: 'previous_attempt_or_unknown_hearing',
            attempts: view.attempts.length,
          },
        );
      }
      return false;
    }
    return (
      ['queued', 'uncertain'].includes(view.message.state) &&
      view.attempts.length < 3 &&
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
      !(receipt.interruptionReason && ['uncertain', 'interrupted'].includes(attempt.state))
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
      if (!this.messages.terminal(view.message))
        this.messages.save(
          view,
          state === 'interrupted'
            ? data.interruptionReason || view.attempts.length >= 3
              ? 'uncertain'
              : 'queued'
            : state,
        );
      if (state === 'heard' && view.details.originId?.startsWith('task_')) {
        const origin = store.record(view.details.originId);
        if (origin && 'conversationId' in origin && JSON.stringify(origin) === view.details.text)
          store.putRecord({
            ...origin,
            data: { ...origin.data, noticePending: false },
          });
      }
    });
    this.cancel.get(attempt.id)?.();
    this.cancel.delete(attempt.id);
    attention.ready('pause');
  }
  private materialize(): void {
    const { store, sessionId } = this.messages.ports;
    for (const record of store.records(sessionId)) {
      if (record.id.startsWith('req_') && record.state === 'open') {
        if (askMessageForRequest(store, record)) continue;
        let input;
        try {
          input = parsePendingInput(jsonObject(record.data)['input']);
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
      } else if ('conversationId' in record && record.data['noticePending'] === true)
        this.messages.announcement(record.id, 'agent', JSON.stringify(record), {
          kind: 'task_notice',
          text: `Agent task (${record.data.title}): ${record.state.replaceAll('_', ' ')}.`,
          taskId: parseId('task', record.id),
        });
    }
  }
  close(): void {
    this.cancel.forEach((cancel) => cancel());
    this.cancel.clear();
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

/** A user stop, prior call or unknown hearing suppresses automatic redelivery. */
export function deliverySuppressed(attempts: Attempt[], callGen: number): boolean {
  return attempts.some(
    (attempt) =>
      attempt.data.interruptionReason !== undefined ||
      attempt.data.callGen !== callGen ||
      attempt.state === 'uncertain',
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
