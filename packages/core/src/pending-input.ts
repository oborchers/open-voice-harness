import { Conflict } from './store';
import { InputError } from './contracts';
import { ApprovalScopes } from './approval-scopes';
import type {
  AttentionSignal,
  AttentionDelivery,
  Clock,
  PendingInput,
  PendingInputPort,
  RequestAnswer,
  RequestId,
  Scheduler,
  SessionId,
} from './contracts';
import type { Store } from './store';
import { parsePendingInput, parseRequestAnswer } from './validation';
import { inputPresentation } from './agent-presentation';
import type { PresentationOptions } from './agent-presentation';

type Entry = {
  input: PendingInput;
  callback: (answer: RequestAnswer) => Promise<void>;
  cancel: () => void;
  answer?: RequestAnswer;
  forwardFailed?: boolean;
  forwarding?: Promise<void>;
  taskEnded?: boolean;
};
export class PendingInputs implements PendingInputPort {
  private readonly scopes = new ApprovalScopes();
  private readonly entries = new Map<RequestId, Entry>();
  constructor(
    private readonly ports: {
      store: Store;
      sessionId: SessionId;
      clock: Clock;
      scheduler: Scheduler;
      attention: AttentionSignal;
      presentation?: PresentationOptions;
    },
  ) {}
  add(input: PendingInput, callback: (answer: RequestAnswer) => Promise<void>): void {
    parsePendingInput(input);
    if (this.entries.has(input.requestId)) throw new Error('Request already exists');
    const value = structuredClone(input);
    delete value.presentation;
    if (this.ports.presentation)
      value.presentation = inputPresentation(input, this.ports.presentation);
    const entry: Entry = { input: value, callback, cancel: () => {} };
    this.entries.set(input.requestId, entry);
    this.persist(entry, 'open');
    if (input.expiresAt !== undefined)
      entry.cancel = this.ports.scheduler.after(
        Math.max(0, Date.parse(input.expiresAt) - Date.parse(this.ports.clock.now())),
        () => {
          void this.answer({ requestId: input.requestId, outcome: 'timeout' }).catch(() => {});
        },
      );
    const approved = this.scopes.answer(value);
    if (
      approved &&
      (input.expiresAt === undefined ||
        Date.parse(input.expiresAt) > Date.parse(this.ports.clock.now()))
    )
      void this.answer(approved).catch(() => {});
    else this.ports.attention.ready('pause');
  }
  restore(input: PendingInput, callback: (answer: RequestAnswer) => Promise<void>): void {
    if (this.entries.has(input.requestId)) return;
    const prior = this.ports.store.record(input.requestId);
    const data = asObject(prior?.data);
    if (data['answer']) {
      const answer = parseRequestAnswer(data['answer']);
      this.entries.set(input.requestId, { input, answer, callback, cancel: () => {} });
      void callback(answer);
    } else this.add(input, callback);
  }
  expireRequest(id: RequestId | undefined): void {
    if (!id) return;
    const entry = this.entries.get(id);
    if (!entry || entry.answer) return;
    entry.answer = { requestId: id, outcome: 'timeout' };
    entry.cancel();
    this.persist(entry, 'expired');
  }
  list(): PendingInput[] {
    return [...this.entries.values()]
      .filter((entry) => !entry.answer)
      .map((entry) => structuredClone(entry.input));
  }
  async answer(value: RequestAnswer): Promise<RequestAnswer> {
    const answer = parseRequestAnswer(value);
    const entry = this.entries.get(answer.requestId);
    if (!entry) throw new InputError('Request is not open');
    if (entry.forwardFailed) throw new Error('Answer forwarding outcome unknown');
    if (entry.answer) {
      if (entry.answer.outcome === 'timeout' && answer.outcome !== 'timeout')
        throw new InputError('Request expired');
      await entry.forwarding;
      return structuredClone(entry.answer);
    }
    if (
      answer.outcome !== 'timeout' &&
      entry.input.expiresAt !== undefined &&
      Date.parse(entry.input.expiresAt) <= Date.parse(this.ports.clock.now())
    )
      throw new InputError('Request expired');
    this.validate(entry.input, answer);
    const selected = this.decline(entry.input, this.scopes.normalize(entry.input, answer));
    // Commit once before forwarding. A lost forwarding response never repeats an effect.
    entry.answer = selected;
    entry.cancel();
    entry.forwarding = this.forward(
      entry,
      selected,
      answer.outcome === 'timeout' ? 'expired' : 'resolved',
    );
    await entry.forwarding;
    return structuredClone(selected);
  }
  private async forward(
    entry: Entry,
    answer: RequestAnswer,
    state: 'resolved' | 'expired',
  ): Promise<void> {
    const version = this.scopes.sessionVersion;
    this.persist(entry, state);
    try {
      await entry.callback(answer);
      if (!entry.taskEnded) this.scopes.remember(entry.input, answer, version);
    } catch (error) {
      if (error instanceof Conflict) throw error;
      entry.forwardFailed = true;
      this.persist(entry, state);
      this.ports.store.recordEvent(this.ports.sessionId, 'request.forward_unknown', {
        requestId: answer.requestId,
      });
      this.ports.attention.ready('pause');
      throw new Error('Answer forwarding outcome unknown', { cause: error });
    }
  }
  private validate(input: PendingInput, answer: RequestAnswer): void {
    if (answer.outcome !== 'answered') return;
    if (
      (input.kind === 'permission' || input.options.length > 0) &&
      !input.options.some((option) => option.id === answer.optionId) &&
      !(input.kind === 'input' && answer.optionId === undefined && typeof answer.text === 'string')
    )
      throw new InputError('Unknown option ID');
    if (!input.options.length && answer.text === undefined && answer.content === undefined)
      throw new InputError('Answer required');
    const schema =
      typeof input.details === 'object' && input.details && !Array.isArray(input.details)
        ? input.details['requestedSchema']
        : undefined;
    if (schema) validateForm(schema, answer.content);
  }
  private decline(input: PendingInput, answer: RequestAnswer): RequestAnswer {
    if (input.kind !== 'permission' || answer.outcome !== 'declined')
      return structuredClone(answer);
    const reject = input.options.find((option) => option.kind === 'reject_once');
    if (!reject) throw new InputError('No single-use rejection option; select an exact option');
    return { ...answer, outcome: 'answered', optionId: reject.id };
  }
  private persist(entry: Entry, state: 'open' | 'resolved' | 'expired'): void {
    this.ports.store.putRecord({
      id: entry.input.requestId,
      sessionId: this.ports.sessionId,
      kind: entry.input.kind,
      state,
      data: JSON.parse(
        JSON.stringify({
          input: entry.input,
          answer: entry.answer ?? null,
          forward_failed: entry.forwardFailed ?? false,
        }),
      ) as import('./contracts').JsonValue,
    });
  }
  expireTask(taskId: string): void {
    this.scopes.expireTask(taskId);
    for (const entry of this.entries.values()) {
      if (entry.input.taskId !== taskId) continue;
      entry.taskEnded = true;
      if (entry.answer) continue;
      entry.answer = { requestId: entry.input.requestId, outcome: 'timeout' };
      entry.cancel();
      this.persist(entry, 'expired');
    }
  }
  endSession(): void {
    this.scopes.endSession();
  }
  close(expire = false): void {
    this.scopes.close();
    for (const entry of this.entries.values()) {
      entry.cancel();
      if (expire && !entry.answer)
        entry.answer = { requestId: entry.input.requestId, outcome: 'timeout' };
    }
  }
}

function validateForm(schema: unknown, content: unknown): void {
  const spec = asObject(schema),
    value = asObject(content),
    props = asObject(spec['properties']);
  if (!content || typeof content !== 'object' || Array.isArray(content))
    throw new InputError('Form object required');
  const required = Array.isArray(spec['required']) ? spec['required'] : [];
  if (required.some((key) => typeof key === 'string' && value[key] === undefined))
    throw new InputError('Required form field missing');
  for (const [key, field] of Object.entries(value)) {
    const rule = asObject(props[key]);
    if (!props[key]) throw new InputError('Unknown form field');
    if (rule['type'] === 'array') {
      const items = asObject(rule['items']);
      if (!Array.isArray(field) || field.some((item) => !matches(items, item)))
        throw new InputError('Invalid form array');
    } else if (!matches(rule, field)) throw new InputError('Invalid form field');
  }
}
function asObject(value: unknown): { [key: string]: unknown } {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as { [key: string]: unknown })
    : {};
}
function matches(rule: { [key: string]: unknown }, value: unknown): boolean {
  if (rule['type'] === 'integer' ? !Number.isInteger(value) : typeof value !== rule['type'])
    return false;
  return !Array.isArray(rule['enum']) || rule['enum'].includes(value);
}

/** Readiness signal reads durable task/request state rather than keeping a second queue. */
export class StateAttention implements AttentionSignal {
  private readonly listeners = new Set<(priority: 'now' | 'pause' | 'silent') => void>();
  private delivery: AttentionDelivery | undefined;
  bindDelivery(delivery: AttentionDelivery): void {
    this.delivery = delivery;
  }
  take(priority: 'now' | 'pause' | 'silent') {
    return this.delivery?.take(priority);
  }
  settle(id: string, receipt: import('./contracts').DeliveryReceipt): void {
    this.delivery?.settle(id, receipt);
  }
  constructor(private readonly read: () => { count: number; summary: string }) {}
  ready(priority: 'now' | 'pause' | 'silent'): void {
    this.listeners.forEach((listener) => listener(priority));
  }
  snapshot(): { count: number; summary: string } {
    return this.read();
  }
  subscribe(listener: (priority: 'now' | 'pause' | 'silent') => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
