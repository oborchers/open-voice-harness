import { Conflict } from '../kernel-errors';
import { InputError, runtimeErrorClass } from '../contracts';
import { ApprovalScopes } from './scopes';
import {
  asObject,
  sameAnswer,
  validateAnswer,
  declineAnswer,
  needsVoiceConfirmation,
  hasVoiceConfirmation,
} from './answers';
import type {
  ApprovalMode,
  AttentionSignal,
  Clock,
  PendingInput,
  PendingInputPort,
  RequestAnswer,
  RequestId,
  Scheduler,
  SessionId,
  Snapshot,
} from '../contracts';
import type { RequestStorePort, RequestMessageQueryPort, Entry } from './ports';
import { expireUnlinkedRequests } from './recovery';
import { openRecord } from './records';
import { parsePendingInput, parseRequestAnswer } from '../validation';

class AnswerForwardUnknown extends Error {}

export class PendingInputs implements PendingInputPort {
  private readonly scopes = new ApprovalScopes();
  private readonly entries = new Map<RequestId, Entry>();
  private readonly expiredAtClose = new Set<RequestId>();
  private readonly openedAt: number;
  constructor(
    private readonly ports: {
      store: RequestStorePort;
      sessionId: SessionId;
      clock: Clock;
      scheduler: Scheduler;
      attention: AttentionSignal;
      mode?: () => ApprovalMode;
      automaticText?: string;
      beforePermission?: (input: PendingInput) => Promise<{ allowed: boolean; reason: string }>;
    },
  ) {
    this.openedAt = ports.store.watermark();
    for (const record of ports.store.openRequests(ports.sessionId)) {
      const input = asObject(asObject(record.data)['input']);
      const correlation = input['correlationId'];
      if (typeof correlation === 'string' && correlation.startsWith('builtin-tool:'))
        this.expireRequest(parsePendingInput(input).requestId);
    }
  }
  /** Stores the request of a new question. Nothing runs for it until it is added or restored. */
  open(input: PendingInput): void {
    this.ports.store.putRecord(openRecord(this.ports.sessionId, input));
  }
  expireUnlinked(requests: Snapshot['requests'], messages: RequestMessageQueryPort): void {
    expireUnlinkedRequests(this.ports.store, requests, messages);
  }
  addAgent(input: PendingInput, callback: (answer: RequestAnswer) => Promise<void>): void {
    this.add(input, callback, true);
  }
  add(
    input: PendingInput,
    callback: (answer: RequestAnswer) => Promise<void>,
    agentPermission = false,
  ): void {
    parsePendingInput(input);
    if (this.ports.store.record(input.requestId)) throw new Error('Request already exists');
    this.register(input, callback, agentPermission);
  }
  private register(
    input: PendingInput,
    callback: Entry['callback'],
    agentPermission = false,
    quiet = false,
    callId = this.ports.store.voice.callId(this.ports.sessionId),
  ): void {
    const value = structuredClone(input);
    const entry: Entry = {
      input: value,
      callId,
      callback,
      cancel: () => {},
      agentPermission,
    };
    this.entries.set(input.requestId, entry);
    this.persist(entry, 'open');
    if (input.expiresAt !== undefined)
      entry.cancel = this.ports.scheduler.after(
        Math.max(0, Date.parse(input.expiresAt) - Date.parse(this.ports.clock.now())),
        () => {
          this.answerInBackground({ requestId: input.requestId, outcome: 'timeout' });
        },
      );
    const automatic = this.automatic(entry);
    const approved = automatic ?? this.scopes.answer(value);
    if (
      approved &&
      (input.expiresAt === undefined ||
        Date.parse(input.expiresAt) > Date.parse(this.ports.clock.now()))
    )
      this.answerInBackground(approved, automatic !== undefined);
    else if (!quiet) this.ports.attention.ready('pause');
  }
  restore(
    input: PendingInput,
    callback: (answer: RequestAnswer) => Promise<void>,
    quiet = false,
  ): void {
    if (this.entries.has(input.requestId)) return;
    parsePendingInput(input);
    const prior = this.ports.store.record(input.requestId);
    const data = asObject(prior?.data);
    if (data['answer']) {
      const answer = parseRequestAnswer(data['answer']);
      this.ports.store.putRecord({
        id: input.requestId,
        sessionId: this.ports.sessionId,
        kind: input.kind,
        state: answer.outcome === 'timeout' ? 'expired' : 'resolved',
        data: { ...data, openedAt: this.openedAt },
      });
      void callback(answer);
    } else {
      const callId = data['callId'];
      this.register(input, callback, false, quiet, typeof callId === 'string' ? callId : '');
    }
  }
  expireRequest(id: RequestId | undefined): RequestAnswer | undefined {
    if (!id) return;
    const entry = this.entries.get(id);
    const answer = { requestId: id, outcome: 'timeout' } as const;
    if (!entry) {
      const { store, sessionId } = this.ports;
      const record = store.record(id);
      if (!record || !('kind' in record) || record.sessionId !== sessionId) return;
      const data = asObject(record.data);
      if (data['answer']) return parseRequestAnswer(data['answer']);
      if (record.state !== 'open') return;
      store.putRecord({
        ...record,
        state: 'expired',
        data: { ...data, answer },
      });
      return answer;
    }
    if (entry.answer) return entry.answer;
    entry.answer = answer;
    entry.cancel();
    this.persist(entry, 'expired');
    this.entries.delete(id);
    return answer;
  }
  list(): PendingInput[] {
    return [...this.entries.values()]
      .filter((entry) => !entry.answer)
      .map((entry) => structuredClone(entry.input));
  }
  answerVoice(value: RequestAnswer): Promise<RequestAnswer> {
    const input = this.entries.get(value.requestId)?.input;
    if (
      input &&
      needsVoiceConfirmation(input, value) &&
      !hasVoiceConfirmation(input, this.ports.store.conversations.history(this.ports.sessionId))
    )
      return Promise.reject(
        new InputError(
          'A new user response after the readback is required before allowing this request',
        ),
      );
    return this.answer(value);
  }
  async answer(value: RequestAnswer, automatic = false): Promise<RequestAnswer> {
    const answer = parseRequestAnswer(value);
    const entry = this.entries.get(answer.requestId);
    if (!entry) return this.replayStored(answer);
    if (entry.forwardFailed) throw new Error('Answer forwarding outcome unknown');
    if (entry.answer) return this.replay(entry, answer);
    if (
      answer.outcome !== 'timeout' &&
      entry.input.expiresAt !== undefined &&
      Date.parse(entry.input.expiresAt) <= Date.parse(this.ports.clock.now())
    )
      throw new InputError('Request expired');
    validateAnswer(entry.input, answer);
    const selected = declineAnswer(entry.input, this.scopes.normalize(entry.input, answer));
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
    try {
      await entry.forwarding;
      return structuredClone(entry.answer);
    } finally {
      this.entries.delete(answer.requestId);
    }
  }
  private async replay(entry: Entry, answer: RequestAnswer): Promise<RequestAnswer> {
    await entry.forwarding;
    return sameAnswer(entry.input, entry.answer!, entry.submitted, answer);
  }
  private replayStored(answer: RequestAnswer): RequestAnswer {
    if (this.expiredAtClose.has(answer.requestId)) {
      if (answer.outcome === 'timeout') return answer;
      throw new InputError('Request expired');
    }
    const record = this.ports.store.record(answer.requestId);
    const data = asObject(record?.data);
    if (
      record?.sessionId !== this.ports.sessionId ||
      data['openedAt'] !== this.openedAt ||
      !data['answer']
    )
      throw new InputError('Request is not open');
    if (typeof data['conflict'] === 'string') throw new Conflict(data['conflict']);
    if (data['forward_failed']) throw new Error('Answer forwarding outcome unknown');
    return sameAnswer(
      parsePendingInput(data['input']),
      parseRequestAnswer(data['answer']),
      data['submitted'] ? parseRequestAnswer(data['submitted']) : undefined,
      answer,
    );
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
      if (error instanceof Conflict) {
        entry.conflict = error.message;
        this.persist(entry, state);
        throw error;
      }
      entry.forwardFailed = true;
      this.persist(entry, state);
      this.ports.store.recordEvent(this.ports.sessionId, 'request.forward_unknown', {
        requestId: answer.requestId,
      });
      this.ports.attention.ready('pause');
      throw new AnswerForwardUnknown('Answer forwarding outcome unknown', { cause: error });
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
      if (answer) this.answerInBackground(answer, true);
    }
  }
  private answerInBackground(answer: RequestAnswer, automatic = false): void {
    void this.answer(answer, automatic).catch((error: unknown) => {
      if (error instanceof Conflict || error instanceof InputError) return;
      const errorClass = runtimeErrorClass(
        error instanceof AnswerForwardUnknown ? error.cause : error,
      );
      if (
        error instanceof AnswerForwardUnknown &&
        errorClass !== 'database' &&
        errorClass !== 'schema'
      )
        return; // The approval path already records the uncertain forwarding outcome.
      this.ports.store.runtimeFailure(this.ports.sessionId, {
        category: 'internal',
        location: 'approval.background',
        errorClass,
      });
    });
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
  private persist(entry: Entry, state: 'open' | 'resolved' | 'expired'): void {
    this.ports.store.putRecord({
      id: entry.input.requestId,
      sessionId: this.ports.sessionId,
      kind: entry.input.kind,
      state,
      data: JSON.parse(
        JSON.stringify({
          input: entry.input,
          callId: entry.callId,
          openedAt: this.openedAt,
          answer: entry.answer ?? null,
          submitted: entry.submitted,
          conflict: entry.conflict,
          forward_failed: entry.forwardFailed ?? false,
        }),
      ) as import('../contracts').JsonValue,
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
      this.entries.delete(entry.input.requestId);
    }
  }
  endSession(): void {
    this.scopes.endSession();
  }
  close(expire = false): void {
    this.scopes.close();
    for (const entry of this.entries.values()) {
      entry.cancel();
      if (expire && !entry.answer) this.expiredAtClose.add(entry.input.requestId);
    }
    this.entries.clear();
  }
}
