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
} from './contracts';
import type { Store } from './store';
import type { PendingInputs } from './pending-input';
import { parseAsk, parseMessageData, parseNotify, parsePendingInput } from './validation';

export const jsonValue = (value: unknown): JsonValue =>
  JSON.parse(JSON.stringify(value)) as JsonValue;
export interface MessagePorts {
  store: Store;
  sessionId: SessionId;
  clock: Clock;
  ids: Identity;
  scheduler: Scheduler;
  inputs: PendingInputs;
  attention: AttentionSignal;
}
/** Durable application identity is shared by REST, ordinary tools and MCP Tasks. */
export class Messages {
  private readonly timers = new Map<MessageId, () => void>();
  private readonly waiters = new Set<() => void>();
  constructor(readonly ports: MessagePorts) {
    for (const message of this.list()) {
      if (message.details.type === 'ask' && !this.terminal(message.message)) this.restore(message);
    }
  }
  list(): MessageView[] {
    return this.ports.store
      .records(this.ports.sessionId)
      .filter((record): record is Message => record.id.startsWith('msg_'))
      .map((message) => this.view(message));
  }
  get(id: string, principal?: string): MessageView {
    const record = this.ports.store.record(parseId('msg', id));
    if (!record || record.sessionId !== this.ports.sessionId || !record.id.startsWith('msg_'))
      throw new Error('Message not found');
    const result = this.view(record as Message);
    if (principal && result.details.principal !== principal) throw new Error('Message not found');
    return result;
  }
  private view(message: Message): MessageView {
    return {
      message,
      details: parseMessageData(message.data),
      attempts: this.ports.store
        .records(this.ports.sessionId)
        .filter(
          (record): record is MessageView['attempts'][number] =>
            record.id.startsWith('att_') && jsonObject(record.data)['messageId'] === message.id,
        ),
    };
  }
  notify(value: unknown, principal = 'local'): MessageView {
    const input = parseNotify(value);
    const id = this.ports.store.mutate(
      `${this.ports.sessionId}:notify:${principal}`,
      input.idempotency_key ?? this.ports.ids.next('msg'),
      JSON.stringify(input),
      () => {
        const priority = this.priority(input, principal);
        if (input.key) {
          for (const prior of this.list()) {
            if (
              prior.details.principal === principal &&
              prior.details.key === input.key &&
              ['queued', 'uncertain'].includes(prior.message.state) &&
              !prior.attempts.some((attempt) => attempt.state === 'pending')
            )
              this.save(prior, 'superseded');
          }
        }
        this.capacity(principal);
        return this.create({
          type: 'notify',
          sender: input.sender,
          principal,
          priority,
          requestedPriority: input.priority,
          text: input.text,
          createdAt: this.ports.clock.now(),
          ...(input.key ? { key: input.key } : {}),
        });
      },
    );
    const result = this.get(id);
    this.ports.attention.ready(result.details.priority);
    return result;
  }
  ask(value: unknown, principal = 'local'): MessageView {
    const input = parseAsk(value);
    // A changed wait duration is a retry of the same question, not a second question.
    const content = { ...input };
    delete content.wait_seconds;
    const id = this.ports.store.mutate(
      `${this.ports.sessionId}:ask:${principal}`,
      input.idempotency_key,
      JSON.stringify(content),
      () => {
        this.capacity(principal);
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
  announcement(originId: string, sender: string, text: string): void {
    if (
      this.list().some((view) => view.details.originId === originId && view.details.text === text)
    )
      return;
    this.create({
      type: 'notify',
      sender,
      principal: 'runtime',
      priority: 'pause',
      text,
      originId,
      createdAt: this.ports.clock.now(),
    });
  }
  private create(details: MessageData, ask?: AskInput): MessageId {
    const id = parseId('msg', this.ports.ids.next('msg'));
    this.ports.store.putRecord({
      id,
      sessionId: this.ports.sessionId,
      state: 'queued',
      data: jsonValue(details),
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
      this.complete(id, answer);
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
    if (!view.details.requestId) throw new Error('Message is not a question');
    return this.ports.inputs.answer({
      requestId: view.details.requestId,
      outcome: 'answered',
      text,
    });
  }
  cancel(id: string, principal: string): void {
    const view = this.get(id, principal);
    if (this.terminal(view.message)) return;
    this.save(view, 'withdrawn');
    this.ports.inputs.expireRequest(view.details.requestId);
  }
  save(view: MessageView, state: Message['state']): void {
    view.details.updatedAt = this.ports.clock.now();
    this.ports.store.putRecord({ ...view.message, state, data: jsonValue(view.details) });
  }
  private priority(input: NotifyInput, principal: string): NotifyInput['priority'] {
    if (input.priority !== 'now') return input.priority;
    const since = Date.parse(this.ports.clock.now()) - 60000;
    if (
      this.list().filter(
        (view) =>
          view.details.principal === principal &&
          view.details.requestedPriority === 'now' &&
          Date.parse(view.details.createdAt) > since,
      ).length >= 3
    )
      return 'pause';
    return 'now';
  }
  private capacity(principal: string): void {
    if (
      this.list().filter(
        (view) => view.details.principal === principal && !this.terminal(view.message),
      ).length >= 100
    )
      throw new Error('Sender queue is full');
  }
  terminal(message: Message): boolean {
    return (
      ['answered', 'expired', 'withdrawn', 'superseded'].includes(message.state) ||
      (parseMessageData(message.data).type === 'notify' &&
        ['heard', 'context_accepted'].includes(message.state))
    );
  }
  wait(id: string, seconds: number, signal?: AbortSignal): Promise<MessageView> {
    const current = this.get(id);
    if (!seconds || this.terminal(current.message) || signal?.aborted)
      return Promise.resolve(current);
    return new Promise((resolve) => {
      let cancel = () => {};
      const done = () => {
        unsubscribe();
        cancel();
        signal?.removeEventListener('abort', done);
        this.waiters.delete(done);
        resolve(this.get(id));
      };
      const unsubscribe = this.ports.store.subscribe((event) => {
        if (event.refs.includes(id) && this.terminal(this.get(id).message)) done();
      });
      cancel = this.ports.scheduler.after(seconds * 1000, done);
      signal?.addEventListener('abort', done, { once: true });
      this.waiters.add(done);
    });
  }
  close(): void {
    this.timers.forEach((cancel) => cancel());
    this.waiters.forEach((done) => done());
  }
}
export function jsonObject(value: JsonValue): { [key: string]: JsonValue } {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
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
