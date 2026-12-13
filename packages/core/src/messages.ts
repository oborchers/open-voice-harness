import { ownsResource } from './auth';
import { InputError } from './contracts';
import { parseId } from './contracts';
import type {
  AskInput,
  AttentionSignal,
  Clock,
  Identity,
  JsonValue,
  Message,
  MessageData,
  MessageId,
  MessageView,
  NotifyInput,
  PendingInput,
  RequestAnswer,
  Record as StateRecord,
  Scheduler,
  SessionId,
  TranscriptInput,
  VoiceInactiveError,
  VoiceStatus,
  VoiceStatusInput,
} from './contracts';
import type { Store } from './store';
import { Conflict } from './store';
import type { PendingInputs } from './pending-input';
import { parseAsk, parseMessageData, parseNotify, parsePendingInput } from './validation';

const jsonValue = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value)) as JsonValue;
export interface MessagePorts {
  store: Store;
  sessionId: SessionId;
  clock: Clock;
  ids: Identity;
  scheduler: Scheduler;
  inputs: PendingInputs;
  attention: AttentionSignal;
  replyBridgeTokenId?: string;
  readVoiceStatus?: (id: SessionId) => VoiceStatus | undefined;
  voiceTarget?: (input: VoiceStatusInput, principal: string, backend?: string) => SessionId;
  owner?: (id: SessionId) => Messages;
  route?: (
    input: NotifyInput | AskInput,
    principal: string,
    kind: 'notify' | 'ask',
    operation: (owner: Messages) => MessageView,
    backend?: string,
  ) => MessageView;
}
export class VoiceInactive extends Error {
  constructor() {
    super('No active voice session in the destination conversation');
  }
  result(): VoiceInactiveError {
    return { error: this.message, code: 'voice_inactive' };
  }
}
/** Durable application identity is shared by REST, ordinary tools and MCP Tasks. */
export class Messages {
  private readonly timers = new Map<MessageId, () => void>();
  private readonly waiters = new Set<(deleted?: boolean) => void>();
  constructor(readonly ports: MessagePorts) {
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
  private scope(kind: 'notify' | 'ask', principal: string): string {
    return messageScope(this.ports.store.session(this.ports.sessionId).folder, kind, principal);
  }
  voiceStatus(input: VoiceStatusInput, principal: string, backend?: string): VoiceStatus {
    const id = this.ports.voiceTarget?.(input, principal, backend) ?? this.ports.sessionId;
    return this.ports.readVoiceStatus?.(id) ?? { active: false, state: 'inactive' };
  }
  private requireActive(input: NotifyInput | AskInput): void {
    if (input.only_if_active && !this.ports.readVoiceStatus?.(this.ports.sessionId)?.active)
      throw new VoiceInactive();
  }
  private view(message: Message): MessageView {
    return {
      message,
      details: parseMessageData(message.data),
      attempts: this.ports.store.deliveryAttempts(this.ports.sessionId, message.id),
    };
  }
  notify(value: unknown, principal = 'local', backend?: string): MessageView {
    const input = parseNotify(value);
    if (input.in_reply_to) {
      this.requireReplySender(input, principal, backend);
      const deliver = (owner: Messages) => owner.receiveSessionReply(input, principal, backend);
      return this.ports.route?.(input, principal, 'notify', deliver, backend) ?? deliver(this);
    }
    const deliver = (owner: Messages) => owner.notifyInSession(input, principal);
    return this.ports.route?.(input, principal, 'notify', deliver, backend) ?? deliver(this);
  }
  toolResult(name: string, result: import('./contracts').ExternalEnvelope): void {
    this.announcement(result.id, name, result.text, { text: result.text });
    this.ports.attention.ready('pause');
  }
  private requireReplySender(input: NotifyInput, principal: string, backend?: string) {
    const { store, replyBridgeTokenId } = this.ports;
    const question = store.sessionQuestions.get(input.in_reply_to!);
    const fromToken = principal.startsWith('token:') && backend === question?.sender;
    const fromBridge = replyBridgeTokenId && principal === `token:${replyBridgeTokenId}`;
    if (!question?.sender || input.sender !== question.sender || (!fromToken && !fromBridge))
      throw new InputError('Session question not found');
    return question;
  }
  private receiveSessionReply(
    input: NotifyInput,
    principal: string,
    backend?: string,
  ): MessageView {
    const { store, sessionId, clock, attention } = this.ports;
    const id = store.transaction(() => {
      const question = this.requireReplySender(input, principal, backend);
      if (question.sessionId !== sessionId) throw new InputError('Session question not found');
      if (question.replyId) {
        if (this.get(question.replyId).details.text !== input.text)
          throw new Conflict('Session question already answered');
        return question.replyId;
      }
      const replyId = this.create({
        type: 'notify',
        sender: question.sender,
        principal,
        priority: 'pause',
        text: input.text,
        createdAt: clock.now(),
        in_reply_to: question.reference,
      });
      store.sessionQuestions.answer(question.reference, replyId);
      return replyId;
    });
    attention.ready('pause');
    return this.get(id);
  }
  private notifyInSession(input: NotifyInput, principal: string): MessageView {
    const id = this.ports.store.mutate(
      this.scope('notify', principal),
      input.idempotency_key ?? this.ports.ids.next('msg'),
      JSON.stringify(input),
      () => {
        this.requireActive(input);
        if (input.key) {
          for (const prior of this.list('queued')) {
            if (
              prior.details.principal === principal &&
              prior.details.key === input.key &&
              ['queued', 'uncertain'].includes(prior.message.state) &&
              !prior.attempts.some((attempt) => attempt.state === 'pending')
            )
              this.save(prior, 'superseded');
          }
        }
        return this.create({
          type: 'notify',
          sender: input.sender,
          principal,
          priority: input.priority,
          requestedPriority: input.priority,
          text: input.text,
          createdAt: this.ports.clock.now(),
          ...(input.only_if_active ? { only_if_active: true } : {}),
          ...(input.key ? { key: input.key } : {}),
        });
      },
    );
    const result = this.get(id);
    this.ports.attention.ready(result.details.priority);
    return result;
  }
  ask(value: unknown, principal = 'local', backend?: string): MessageView {
    const input = parseAsk(value);
    const deliver = (owner: Messages) => owner.askInSession(input, principal);
    return this.ports.route?.(input, principal, 'ask', deliver, backend) ?? deliver(this);
  }
  private askInSession(input: AskInput, principal: string): MessageView {
    // A changed wait duration is a retry of the same question, not a second question.
    const content = { ...input };
    delete content.wait_seconds;
    const id = this.ports.store.mutate(
      this.scope('ask', principal),
      input.idempotency_key,
      JSON.stringify(content),
      () => {
        this.requireActive(input);
        const requestId = parseId('req', this.ports.ids.next('req'));
        return this.create(
          {
            type: 'ask',
            sender: input.sender,
            principal,
            priority: 'pause',
            text: input.question,
            idempotency_key: input.idempotency_key,
            options: input.options ?? [],
            createdAt: this.ports.clock.now(),
            requestId,
            ...(input.only_if_active ? { only_if_active: true } : {}),
            ...(input.expires_in === undefined
              ? {}
              : {
                  expiresAt: new Date(
                    Date.parse(this.ports.clock.now()) + input.expires_in * 1000,
                  ).toISOString(),
                }),
          },
          input,
        );
      },
    );
    const result = this.get(id);
    if (!this.terminal(result.message)) this.restore(result);
    this.ports.attention.ready('pause');
    return this.get(id);
  }
  announcement(
    originId: string,
    sender: string,
    text: string,
    transcript: Pick<TranscriptInput, 'kind' | 'text' | 'requestId' | 'taskId'>,
  ): void {
    if (this.ports.store.hasAnnouncement(this.ports.sessionId, originId, text)) return;
    this.create(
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
  /** A typed answer shares durable voice delivery while retaining its assistant identity. */
  reply(
    originId: string,
    text: string,
    typedMessageId: import('./contracts').TypedMessageId,
  ): void {
    this.create(
      {
        type: 'notify',
        sender: 'assistant',
        principal: 'runtime',
        priority: 'now',
        text,
        originId,
        createdAt: this.ports.clock.now(),
      },
      undefined,
      { role: 'assistant', origin: 'typed', typedMessageId, text },
    );
    this.ports.attention.ready('now');
  }
  private create(
    details: MessageData,
    ask?: AskInput,
    transcript?: Partial<TranscriptInput>,
  ): MessageId {
    const id = parseId('msg', this.ports.ids.next('msg'));
    this.ports.store.putRecord({
      id,
      sessionId: this.ports.sessionId,
      state: 'queued',
      data: jsonValue(details),
    });
    this.ports.store.transcript(this.ports.sessionId, {
      role: 'agent',
      origin: 'agent',
      text: details.text,
      hearing: 'uncertain',
      ...transcript,
      messageId: id,
    });
    if (ask && details.requestId) {
      const input: PendingInput = {
        requestId: details.requestId,
        source: details.sender,
        correlationId: ask.idempotency_key,
        kind: 'input',
        question: details.text,
        options: ask.options ?? [],
        details: { messageId: id },
        ...(details.expiresAt === undefined ? {} : { expiresAt: details.expiresAt }),
      };
      this.ports.store.putRecord({
        id: input.requestId,
        sessionId: this.ports.sessionId,
        kind: 'input',
        state: 'open',
        data: jsonValue({ input, answer: null, forward_failed: false }),
      });
    }
    return id;
  }
  private restore(view: MessageView): void {
    const id = view.message.id;
    if (this.timers.has(id)) return;
    const record = this.ports.store.record(view.details.requestId!);
    const data = jsonObject(record!.data);
    const input = parsePendingInput(data['input']);
    this.timers.set(id, () => {});
    this.ports.inputs.restore(input, (answer) => {
      try {
        this.complete(id, answer);
      } finally {
        this.timers.delete(id);
      }
      return Promise.resolve();
    });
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
  cancel(id: string, principal: string): MessageView {
    const view = this.get(id, principal);
    if (view.message.sessionId !== this.ports.sessionId)
      return this.owner(view.message.sessionId).cancel(id, principal);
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
        (view.details.deferred || ['queued', 'uncertain'].includes(view.message.state)),
    );
    if (!queued.length) return;
    this.ports.store.transaction(() => {
      for (const view of queued) this.endVoiceMessage(view);
    });
  }
  private endVoiceMessage(view: MessageView): void {
    const pending = view.attempts.filter((attempt) => attempt.state === 'pending');
    for (const attempt of pending) this.ports.store.putRecord({ ...attempt, state: 'uncertain' });
    const answer = this.ports.inputs.expireRequest(view.details.requestId);
    if (answer) view.details.answer = answer;
    this.timers.get(view.message.id)?.();
    this.timers.delete(view.message.id);
    if (answer && answer.outcome !== 'timeout') this.save(view, 'answered');
    else if (view.details.deferred) this.save(view, 'expired');
    else if (pending.length || view.message.state === 'uncertain') {
      view.details.callEnded = true;
      this.save(view, 'uncertain');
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
      (details.type === 'notify' && ['heard', 'context_accepted'].includes(message.state))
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
export function jsonObject(value: unknown): { [key: string]: JsonValue } {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as { [key: string]: JsonValue })
    : {};
}

/** Only a reciprocal record link identifies a core-owned ask, never arbitrary backend details. */
export function askMessageForRequest(store: Store, request: StateRecord): MessageId | undefined {
  if (!request.id.startsWith('req_')) return;
  const input = jsonObject(jsonObject(request.data)['input'] ?? null);
  const id = jsonObject(input['details'] ?? null)['messageId'];
  if (typeof id !== 'string') return;
  const message = store.record(id);
  if (!message?.id.startsWith('msg_') || message.sessionId !== request.sessionId) return;
  const details = jsonObject(message.data);
  if (details['type'] !== 'ask' || details['requestId'] !== request.id) return;
  return parseId('msg', message.id);
}

export function messageScope(folder: string, kind: 'notify' | 'ask', principal: string): string {
  return JSON.stringify([folder, 'message', kind, principal]);
}
