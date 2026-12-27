import { ownsResource } from '../access';
import { InputError } from '../contracts';
import { parseId } from '../contracts';
import type {
  AskInput,
  JsonValue,
  Message,
  MessageId,
  MessageView,
  NotifyInput,
  RequestAnswer,
  SessionId,
  TaskId,
  TranscriptInput,
  VoiceStatus,
  VoiceStatusInput,
  WebhookNoticeReceipt,
} from '../contracts';
import type { MessageRuntimePorts, MessageScopeKind } from './ports';
import {
  parseAsk,
  parseMessageData,
  parseNotify,
  parsePendingInput,
  parseWebhookNotice,
  readMessageData,
} from '../validation';
import { jsonObject } from '../json';
import { noticeValidity } from './validity';
import { noticeFiles } from './files';
import { MessageCreation, subject } from './creation';
import { currentAttempts, liveCallNotice } from './relevance';
import { messageScope } from './identity';

const jsonValue = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue;
export type MessagePorts = MessageRuntimePorts<Messages>;
/** Durable application identity is shared by REST, ordinary tools and MCP Tasks. */
export class Messages {
  private readonly creation: MessageCreation;
  private readonly timers = new Map<MessageId, () => void>();
  private readonly waiters = new Set<(deleted?: boolean) => void>();
  constructor(readonly ports: MessagePorts) {
    this.creation = new MessageCreation(ports);
    // A runtime created from stored state has no surviving voice call.
    this.expireVoiceMessages();
    for (const message of this.list('open')) {
      if (message.details.type === 'ask' && !this.terminal(message.message)) this.restore(message);
    }
  }
  list(selection?: 'open' | 'queued'): MessageView[] {
    return this.ports.store
      .messages(this.ports.sessionId, selection)
      .map((message) => this.view(message));
  }
  get(id: string, principal?: string): MessageView {
    const record = this.ports.store.record(parseId('msg', id));
    if (!record || !record.id.startsWith('msg_')) throw new InputError('Message not found');
    const message = record as Message;
    if (principal && !ownsResource(principal, parseMessageData(message.data).principal))
      throw new InputError('Message not found');
    if (record.sessionId !== this.ports.sessionId)
      return this.owner(record.sessionId).get(id, principal);
    return this.view(message);
  }
  private owner(id: SessionId): Messages {
    if (
      this.ports.store.session(id).folder !== this.ports.store.session(this.ports.sessionId).folder
    )
      throw new InputError('Message not found');
    const owner = this.ports.owner?.(id);
    if (!owner) throw new InputError('Message not found');
    return owner;
  }
  private scope(kind: MessageScopeKind, principal: string): string {
    return messageScope(this.ports.store.session(this.ports.sessionId).folder, kind, principal);
  }
  voiceStatus(input: VoiceStatusInput, principal: string, backend?: string): VoiceStatus {
    const id = this.ports.voiceTarget?.(input, principal, backend) ?? this.ports.sessionId;
    return this.ports.readVoiceStatus?.(id) ?? { active: false, state: 'inactive' };
  }
  private view(message: Message): MessageView {
    const details = parseMessageData(message.data);
    const validity = noticeValidity(message, details, Date.parse(this.ports.clock.now()));
    return {
      message,
      details,
      attempts: this.ports.store.deliveryAttempts(this.ports.sessionId, message.id),
      ...(validity && { validity }),
    };
  }
  notify(value: unknown, principal = 'local', backend?: string): MessageView {
    const input = parseNotify(value);
    const deliver = (owner: Messages, taskId?: TaskId, standalone?: true) =>
      owner.notifyInSession(input, principal, taskId, standalone);
    return this.ports.route?.(input, principal, 'notify', deliver, backend) ?? deliver(this);
  }
  webhookNotice(value: unknown, principal: string, sender: string): WebhookNoticeReceipt {
    const { event_id, text } = parseWebhookNotice(value);
    const input: NotifyInput = { text, sender, priority: 'silent', idempotency_key: event_id };
    const accepted = this.ports.store.transaction(() =>
      this.ports.route?.(input, principal, 'webhook', (owner) =>
        owner.notifyInSession(input, principal, undefined, true, 'webhook'),
      ),
    );
    if (!accepted) throw new InputError('Webhook notices need message routing');
    return { message_id: accepted.message.id };
  }
  toolResult(
    name: string,
    result: import('../contracts').ExternalEnvelope,
    toolEvent?: import('../contracts').TranscriptToolEvent,
    attachments: import('../contracts').TranscriptAttachment[] = [],
  ): void {
    this.announcement(result.id, name, result.text, {
      text: result.text,
      ...(toolEvent ? { toolEvent } : { toolDelivery: true }),
      ...(attachments.length ? { attachments } : {}),
    });
    this.ports.attention.ready('pause');
  }
  private notifyInSession(
    input: NotifyInput,
    principal: string,
    taskId?: TaskId,
    standalone?: true,
    kind: 'notify' | 'webhook' = 'notify',
  ): MessageView {
    const id = this.ports.store.mutate(
      this.scope(kind, principal),
      input.idempotency_key ?? this.ports.ids.next('msg'),
      kind === 'webhook' ? input.text : JSON.stringify(input),
      () => {
        const sharedTopic = input.shared_topic?.trim();
        if (input.shared_topic !== undefined && (!standalone || !sharedTopic))
          throw new InputError('Shared notices require a topic and no task ID');
        this.creation.requireActive(input);
        const files =
          input.files && noticeFiles(this.ports.storedFile, this.ports.sessionId, input.files);
        const createdAt = this.ports.clock.now();
        if (input.key) this.replaceNotice(input.key, principal, taskId, createdAt);
        return this.creation.create({
          type: 'notify',
          sender: input.sender,
          principal,
          ...(taskId ? { taskId } : {}),
          priority: input.priority,
          requestedPriority: input.priority,
          text: input.text,
          createdAt,
          ...(files ? { files } : {}),
          ...(input.expires_in === undefined
            ? {}
            : {
                expiresAt: new Date(Date.parse(createdAt) + input.expires_in * 1000).toISOString(),
              }),
          ...(standalone ? { standalone } : {}),
          ...(sharedTopic ? { sharedTopic } : {}),
          ...subject(input),
          ...(input.only_if_active ? { only_if_active: true } : {}),
          ...(input.key ? { key: input.key } : {}),
        });
      },
    );
    const result = this.get(id);
    if (
      (result.validity ?? 'current') === 'current' &&
      (!result.details.standalone ||
        liveCallNotice(this.ports.store, this.ports.sessionId, result.details))
    )
      // A standalone notice never interrupts: even priority now waits for the pause.
      this.ports.attention.ready(result.details.standalone ? 'pause' : result.details.priority);
    return result;
  }
  private replaceNotice(key: string, principal: string, taskId: TaskId | undefined, at: string) {
    const { store, sessionId } = this.ports;
    const asOf = Date.parse(at);
    for (const message of store.keyedNotices(sessionId, key, principal, taskId)) {
      const data = readMessageData(message.data);
      if (data && noticeValidity(message, data, asOf) === 'current')
        this.invalidateNotice(this.view(message), 'superseded', at);
    }
  }
  private invalidateNotice(view: MessageView, reason: 'superseded' | 'withdrawn', at: string) {
    view.details.noticeInvalidation = { reason, at };
    const undelivered = !this.terminal(view.message) && !view.attempts.length;
    this.save(view, undelivered ? reason : view.message.state);
  }
  ask(value: unknown, principal = 'local', backend?: string): MessageView {
    const input = parseAsk(value);
    const deliver = (owner: Messages, taskId?: TaskId, standalone?: true) =>
      owner.askInSession(input, principal, taskId, standalone);
    return this.ports.route?.(input, principal, 'ask', deliver, backend) ?? deliver(this);
  }
  private askInSession(
    input: AskInput,
    principal: string,
    taskId?: TaskId,
    standalone?: true,
  ): MessageView {
    const id = this.creation.ask(input, principal, taskId, standalone);
    const result = this.get(id);
    if (!this.terminal(result.message)) this.restore(result);
    if (!result.details.standalone) this.ports.attention.ready('pause');
    return this.get(id);
  }
  announcement(
    originId: string,
    sender: string,
    text: string,
    transcript: Pick<
      TranscriptInput,
      'kind' | 'text' | 'requestId' | 'taskId' | 'toolEvent' | 'toolDelivery' | 'attachments'
    >,
  ): void {
    if (this.ports.store.hasAnnouncement(this.ports.sessionId, originId, text)) return;
    this.creation.create(
      {
        type: 'notify',
        sender,
        principal: 'runtime',
        priority: 'pause',
        text,
        originId,
        createdAt: this.ports.clock.now(),
      },
      undefined,
      transcript,
    );
  }
  private restore(view: MessageView): void {
    const id = view.message.id;
    if (this.timers.has(id)) return;
    const record = this.ports.store.record(view.details.requestId!);
    const data = jsonObject(record!.data);
    const input = parsePendingInput(data['input']);
    this.timers.set(id, () => {});
    this.ports.inputs.restore(
      input,
      (answer) => {
        try {
          this.complete(id, answer);
        } finally {
          this.timers.delete(id);
        }
        return Promise.resolve();
      },
      view.details.standalone,
    );
  }
  private complete(id: MessageId, answer: RequestAnswer): void {
    const view = this.get(id);
    if (this.terminal(view.message)) return;
    view.details.answer = answer;
    this.save(view, answer.outcome === 'timeout' ? 'expired' : 'answered');
  }
  async answer(id: string, text: string): Promise<RequestAnswer> {
    const view = this.get(id);
    if (view.message.sessionId !== this.ports.sessionId)
      return this.owner(view.message.sessionId).answer(id, text);
    if (!view.details.requestId) throw new InputError('Message is not a question');
    return this.ports.inputs.answer({
      requestId: view.details.requestId,
      outcome: 'answered',
      text,
    });
  }
  answerHere(id: string, text: string): Promise<RequestAnswer> {
    if (this.ports.store.record(parseId('msg', id))?.sessionId !== this.ports.sessionId)
      throw new InputError('Message not found in this conversation');
    return this.answer(id, text);
  }
  cancel(id: string, principal: string): MessageView {
    const view = this.get(id, principal);
    if (view.message.sessionId !== this.ports.sessionId)
      return this.owner(view.message.sessionId).cancel(id, principal);
    if (view.validity) {
      if (view.validity === 'current')
        this.invalidateNotice(view, 'withdrawn', this.ports.clock.now());
      return this.get(id, principal);
    }
    if (this.terminal(view.message)) return view;
    this.save(view, 'withdrawn');
    this.ports.inputs.expireRequest(view.details.requestId);
    return this.get(id, principal);
  }
  expireVoiceMessages(): void {
    const queued = this.list('open').filter(
      (view) =>
        view.details.only_if_active &&
        !view.details.callEnded &&
        (view.details.deferred || view.message.state === 'queued'),
    );
    if (!queued.length) return;
    this.ports.store.transaction(() => {
      for (const view of queued) this.endVoiceMessage(view);
    });
  }
  private endVoiceMessage(view: MessageView): void {
    const pending = view.attempts.filter((attempt) => attempt.state === 'pending');
    for (const attempt of pending)
      this.ports.store.putRecord({
        ...attempt,
        state: attempt.data.accepted ? 'accepted' : 'interrupted',
        data: { ...attempt.data, spoken: true },
      });
    const delivered = pending.some((attempt) => attempt.data.accepted);
    const answer = this.ports.inputs.expireRequest(view.details.requestId);
    if (answer) view.details.answer = answer;
    this.timers.get(view.message.id)?.();
    this.timers.delete(view.message.id);
    if (answer && answer.outcome !== 'timeout') this.save(view, 'answered');
    else if (view.details.deferred) this.save(view, 'expired');
    else if (delivered) this.save(view, 'accepted');
    else if (
      pending.length ||
      currentAttempts(view.attempts, view.details).some(({ data }) => data.spoken)
    ) {
      view.details.callEnded = true;
      this.save(view, 'queued');
    } else this.save(view, 'expired');
  }
  save(view: MessageView, state: Message['state']): void {
    if (['answered', 'expired', 'withdrawn', 'superseded'].includes(state))
      delete view.details.deferred;
    view.details.updatedAt = this.ports.clock.now();
    this.ports.store.putRecord({ ...view.message, state, data: jsonValue(view.details) });
  }
  terminal(message: Message): boolean {
    const details = parseMessageData(message.data);
    return (
      ['answered', 'expired', 'withdrawn', 'superseded'].includes(message.state) ||
      details.callEnded === true ||
      (details.type === 'notify' && message.state === 'accepted')
    );
  }
  wait(id: string, seconds: number, signal?: AbortSignal): Promise<MessageView> {
    const current = this.get(id);
    if (current.message.sessionId !== this.ports.sessionId)
      return this.owner(current.message.sessionId).wait(id, seconds, signal);
    if (!seconds || this.terminal(current.message) || signal?.aborted)
      return Promise.resolve(current);
    return new Promise((resolve) => {
      let cancel = () => {};
      const done = (deleted = false) => {
        unsubscribe();
        cancel();
        signal?.removeEventListener('abort', abort);
        this.waiters.delete(done);
        resolve(
          deleted
            ? {
                ...current,
                message: { ...current.message, state: 'expired' },
                details: {
                  ...current.details,
                  ...(current.details.requestId
                    ? {
                        answer: {
                          requestId: current.details.requestId,
                          outcome: 'timeout' as const,
                        },
                      }
                    : {}),
                },
              }
            : this.get(id),
        );
      };
      const unsubscribe = this.ports.store.subscribe((event) => {
        if (!event.refs.includes(id)) return;
        const view = this.get(id);
        if (this.terminal(view.message) || (!current.details.deferred && view.details.deferred))
          done();
      });
      cancel = this.ports.scheduler.after(seconds * 1000, done);
      const abort = () => done();
      signal?.addEventListener('abort', abort, { once: true });
      this.waiters.add(done);
    });
  }
  close(deleted = false): void {
    this.timers.forEach((cancel) => cancel());
    this.waiters.forEach((done) => done(deleted));
  }
}
