import { Conflict } from './store';
import { InputError } from './contracts';
import { ApprovalScopes } from './approval-scopes';
import type {
  ApprovalMode,
  AttentionSignal,
  AttentionDelivery,
  Clock,
  JsonValue,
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
  submitted?: RequestAnswer;
  forwardFailed?: boolean;
  forwarding?: Promise<void>;
  taskEnded?: boolean;
  agentPermission?: boolean;
};
export class RequestAnswerConflict extends Conflict {
  constructor(readonly choice: string) {
    super(`Already answered: ${choice}`);
  }
}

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
      mode?: () => ApprovalMode;
      automaticText?: string;
      beforePermission?: (input: PendingInput) => Promise<{ allowed: boolean; reason: string }>;
    },
  ) {}
  addAgent(input: PendingInput, callback: (answer: RequestAnswer) => Promise<void>): void {
    this.add(input, callback, true);
  }
  add(
    input: PendingInput,
    callback: (answer: RequestAnswer) => Promise<void>,
    agentPermission = false,
  ): void {
    parsePendingInput(input);
    if (this.entries.has(input.requestId)) throw new Error('Request already exists');
    const value = structuredClone(input);
    delete value.presentation;
    if (this.ports.presentation)
      value.presentation = inputPresentation(input, this.ports.presentation);
    const entry: Entry = { input: value, callback, cancel: () => {}, agentPermission };
    this.entries.set(input.requestId, entry);
    this.persist(entry, 'open');
    if (input.expiresAt !== undefined)
      entry.cancel = this.ports.scheduler.after(
        Math.max(0, Date.parse(input.expiresAt) - Date.parse(this.ports.clock.now())),
        () => {
          void this.answer({ requestId: input.requestId, outcome: 'timeout' }).catch(() => {});
        },
      );
    const automatic = this.automatic(entry);
    const approved = automatic ?? this.scopes.answer(value);
    if (
      approved &&
      (input.expiresAt === undefined ||
        Date.parse(input.expiresAt) > Date.parse(this.ports.clock.now()))
    )
      void this.answer(approved, automatic !== undefined).catch(() => {});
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
  answerVoice(value: RequestAnswer): Promise<RequestAnswer> {
    const input = this.entries.get(value.requestId)?.input;
    if (
      input?.correlationId === 'approval-mode:auto' &&
      value.outcome === 'answered' &&
      value.optionId === 'confirm-auto'
    ) {
      const after = asObject(input.details)['afterSequence'];
      const history = this.ports.store.conversations.history(this.ports.sessionId);
      const readback = history.find(
        (entry) =>
          typeof after === 'number' &&
          entry.sequence > after &&
          entry.role === 'assistant' &&
          entry.origin === 'voice',
      );
      const received =
        readback &&
        history.some(
          (entry) =>
            entry.sequence > readback.sequence &&
            entry.role === 'user' &&
            entry.hearing === 'received',
        );
      if (!received)
        return Promise.reject(
          new InputError(
            'A new user response after the readback is required before enabling automatic approval',
          ),
        );
    }
    return this.answer(value);
  }
  async answer(value: RequestAnswer, automatic = false): Promise<RequestAnswer> {
    const answer = parseRequestAnswer(value);
    const entry = this.entries.get(answer.requestId);
    if (!entry) throw new InputError('Request is not open');
    if (entry.forwardFailed) throw new Error('Answer forwarding outcome unknown');
    if (entry.answer) return this.replay(entry, answer);
    if (
      answer.outcome !== 'timeout' &&
      entry.input.expiresAt !== undefined &&
      Date.parse(entry.input.expiresAt) <= Date.parse(this.ports.clock.now())
    )
      throw new InputError('Request expired');
    this.validate(entry.input, answer);
    const selected = this.decline(entry.input, this.scopes.normalize(entry.input, answer));
    // Commit once before forwarding. A lost forwarding response never repeats an effect.
    entry.submitted = structuredClone(answer);
    entry.answer = selected;
    entry.cancel();
    entry.forwarding = this.forward(
      entry,
      selected,
      answer.outcome === 'timeout' ? 'expired' : 'resolved',
      automatic,
    );
    await entry.forwarding;
    return structuredClone(entry.answer);
  }
  private async replay(entry: Entry, answer: RequestAnswer): Promise<RequestAnswer> {
    await entry.forwarding;
    const accepted = entry.answer!;
    if (answer.outcome === 'timeout') return structuredClone(accepted);
    if (accepted.outcome === 'timeout') throw new InputError('Request expired');
    if (!sameChoice(entry.submitted ?? accepted, answer))
      throw new RequestAnswerConflict(describeChoice(entry.input, accepted));
    return structuredClone(accepted);
  }
  private async forward(
    entry: Entry,
    answer: RequestAnswer,
    state: 'resolved' | 'expired',
    automatic: boolean,
  ): Promise<void> {
    const version = this.scopes.sessionVersion;
    try {
      if (entry.agentPermission && this.ports.beforePermission)
        answer = await this.permission(entry, answer);
      entry.answer = answer;
      this.persist(entry, state);
      if (
        automatic &&
        answer.outcome === 'answered' &&
        entry.input.options.some(
          (option) => option.id === answer.optionId && option.kind === 'allow_once',
        )
      )
        this.auditAutomatic(entry, answer);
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
  private automatic(entry: Entry): RequestAnswer | undefined {
    if (
      !entry.agentPermission ||
      entry.input.kind !== 'permission' ||
      this.ports.mode?.() !== 'auto'
    )
      return;
    const option = entry.input.options.find((item) => item.kind === 'allow_once');
    if (!option) return;
    return {
      requestId: entry.input.requestId,
      outcome: 'answered',
      optionId: option.id,
      scope: 'once',
    };
  }
  modeChanged(): void {
    for (const entry of this.entries.values()) {
      if (entry.answer) continue;
      const answer = this.automatic(entry);
      if (answer) void this.answer(answer, true).catch(() => {});
    }
  }
  private async permission(entry: Entry, answer: RequestAnswer): Promise<RequestAnswer> {
    if (
      !entry.agentPermission ||
      answer.outcome !== 'answered' ||
      !entry.input.options.some(
        (option) => option.id === answer.optionId && option.kind === 'allow_once',
      )
    )
      return answer;
    const decision = await this.ports.beforePermission?.(entry.input);
    // Task completion or expiry while the hook ran must never forward an approval.
    if (entry.taskEnded) return { requestId: answer.requestId, outcome: 'timeout' };
    if (!decision || decision.allowed) return answer;
    this.ports.store.recordEvent(this.ports.sessionId, 'request.denied', {
      requestId: answer.requestId,
      reason: decision.reason,
    });
    const reject = entry.input.options.find((option) => option.kind === 'reject_once');
    return reject
      ? { requestId: answer.requestId, outcome: 'answered', optionId: reject.id }
      : { requestId: answer.requestId, outcome: 'declined' };
  }
  private auditAutomatic(entry: Entry, answer: RequestAnswer): void {
    const { store, sessionId } = this.ports;
    store.transaction(() => {
      store.recordEvent(sessionId, 'request.auto_allowed', {
        requestId: answer.requestId,
        source: entry.input.source,
        optionId: answer.optionId,
        scope: 'once',
        target: entry.input.approval ?? null,
      });
      store.transcript(sessionId, {
        role: 'agent',
        origin: 'agent',
        hearing: 'uncertain',
        kind: 'input_request',
        requestId: answer.requestId,
        ...(entry.input.taskId ? { taskId: entry.input.taskId } : {}),
        text: (this.ports.automaticText ?? 'Automatically allowed: {source}: {question}')
          .replaceAll('{source}', entry.input.source)
          .replaceAll('{question}', entry.input.question),
      });
    });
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

function sameChoice(left: RequestAnswer, right: RequestAnswer): boolean {
  return (
    left.outcome === right.outcome &&
    left.optionId === right.optionId &&
    (left.scope ?? 'once') === (right.scope ?? 'once') &&
    left.text === right.text &&
    orderedContent(left.content) === orderedContent(right.content)
  );
}

function orderedContent(content: JsonValue | undefined): string | undefined {
  return JSON.stringify(content, (_key, value: JsonValue) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, value[key]]),
    );
  });
}

function describeChoice(input: PendingInput, answer: RequestAnswer): string {
  const option = input.options.find(({ id }) => id === answer.optionId);
  if (option) {
    const scope = answer.scope;
    return scope && scope !== 'once' ? `${option.label} (${scope})` : option.label;
  }
  return answer.text ?? JSON.stringify(answer.content) ?? answer.outcome;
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
