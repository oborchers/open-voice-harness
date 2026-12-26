import type {
  AgentAcceptance,
  AgentBackend,
  AgentEvent,
  AgentId,
  AgentLaunch,
  AgentResult,
  AgentRunSettings,
  AgentSubmission,
  LiveTool,
  ModelProvider,
  ProfileText,
  RequestAnswer,
  TaskId,
  TaskText,
} from '@ovh/core/contracts';
import { BuiltinFailure } from './builtin-state';
import { abortLoop, builtinDefaults, builtinLoop, loopFailure } from './builtin-loop';
import type { LoopOutcome, LoopPorts, LoopRun } from './builtin-loop';

interface Run extends LoopRun {
  result: AgentResult;
  fingerprint: string;
  done: boolean;
  stop: () => void;
}
/** A bounded task runner. It receives a model and the gate, never the raw tool service. */
export class BuiltinAgent implements AgentBackend {
  readonly backendGen = 1;
  readonly capabilities = {
    steer: false,
    cancel: true,
    recovery: 'lost',
    permissions: false,
    inputRequests: false,
    protocolRevision: 'ovh.builtin.v1',
    effectGuarantee: 'gated',
    maxConcurrentTasks: 4 as number,
    operationIdempotency: { submit: 'connection', steer: 'none', cancel: 'none', answer: 'none' },
  } as const;
  private readonly tasks = new Map<TaskId, Run>();
  private readonly keys = new Map<string, Run>();
  private readonly listeners = new Set<(event: AgentEvent) => void>();
  private closed = false;
  constructor(
    private readonly ports: Omit<LoopPorts, 'instructions'> & {
      instructions: ProfileText | (() => ProfileText);
      captureContext?(): <T>(work: () => T) => T;
      agentId: AgentId;
      /** The fixed model of the profile, named in every result. */
      ran?: AgentRunSettings;
      tools: () => LiveTool[];
      taskModel?(input: AgentSubmission): ModelProvider;
    },
  ) {
    this.capabilities = {
      ...this.capabilities,
      maxConcurrentTasks: ports.limits?.maxConcurrentTasks ?? builtinDefaults.maxConcurrentTasks,
    };
  }
  listAgents(): AgentId[] {
    return this.closed ? [] : [this.ports.agentId];
  }
  startAgent(input: AgentLaunch): Promise<void> {
    return input.agentId === this.ports.agentId && !this.closed
      ? Promise.resolve()
      : Promise.reject(new Error('Unknown builtin agent'));
  }
  attach(_agentId: AgentId, _reference: string): Promise<void> {
    return Promise.reject(new Error('Builtin tasks cannot reattach'));
  }
  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  steer(_taskId: TaskId, _prompt: TaskText): Promise<void> {
    return Promise.reject(new Error('Builtin steering unavailable'));
  }
  answerRequest(_answer: RequestAnswer): Promise<void> {
    return Promise.reject(new Error('Builtin requests unavailable'));
  }
  submit(input: AgentSubmission): AgentAcceptance {
    return this.prepareSubmission()(input);
  }
  prepareSubmission(): (input: AgentSubmission) => AgentAcceptance {
    const { instructions } = this.ports;
    const context = this.ports.captureContext?.() ?? (<T>(work: () => T) => work());
    const pinned = context(() =>
      typeof instructions === 'function' ? instructions() : instructions,
    );
    return (input) => context(() => this.accept(input, pinned));
  }
  private accept(input: AgentSubmission, instructions: ProfileText): AgentAcceptance {
    if (this.closed || input.agentId !== this.ports.agentId)
      throw new Error('Unknown builtin agent');
    const fingerprint = JSON.stringify(input);
    const prior = this.keys.get(input.idempotencyKey);
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new Error('Idempotency conflict');
      return this.acceptance(prior.input.taskId);
    }
    if (
      this.capabilities.maxConcurrentTasks > 0 &&
      [...this.tasks.values()].filter((task) => !task.done).length >=
        this.capabilities.maxConcurrentTasks
    )
      throw new Error('Builtin concurrency limit');
    const run: Run = {
      input,
      controller: new AbortController(),
      effectPending: false,
      result: {
        taskId: input.taskId,
        state: 'accepted',
        output: '',
        ...(this.ports.ran ? { ran: this.ports.ran } : {}),
      },
      fingerprint,
      done: false,
      stop: () => {},
    };
    this.tasks.set(input.taskId, run);
    this.keys.set(input.idempotencyKey, run);
    if (this.ports.limits?.taskTimeoutMs)
      run.stop = this.ports.scheduler.after(this.ports.limits.taskTimeoutMs, () =>
        abortLoop(this.ports, run, 'task_timeout'),
      );
    void this.work(run, instructions);
    return this.acceptance(input.taskId);
  }
  private acceptance(taskId: TaskId): AgentAcceptance {
    return { state: 'accepted', taskId, startState: 'confirmed', backendSessionId: taskId };
  }
  status(taskId: TaskId) {
    return this.result(taskId).state;
  }
  result(taskId: TaskId): AgentResult {
    return { ...(this.tasks.get(taskId)?.result ?? { taskId, state: 'unknown', output: '' }) };
  }
  cancel(taskId: TaskId): 'requested' {
    const run = this.tasks.get(taskId);
    if (run && !run.done) {
      run.result.state = 'cancel_requested';
      abortLoop(this.ports, run, 'cancel');
    }
    return 'requested';
  }
  private tools(): LiveTool[] {
    return structuredClone(this.ports.tools()).filter(
      // A name with two underscores is a connected tool, also one of a server called agent.
      (tool) =>
        (tool.name.includes('__') || !tool.name.startsWith('agent_')) &&
        !['answer', 'approval_mode'].includes(tool.name),
    );
  }
  private async work(run: Run, instructions: ProfileText): Promise<void> {
    await Promise.resolve();
    if (run.done) return;
    let outcome: LoopOutcome;
    try {
      run.controller.signal.throwIfAborted();
      run.result.state = 'running';
      this.emit(run, { type: 'progress' });
      const model = this.ports.taskModel?.(run.input) ?? this.ports.model;
      outcome = await builtinLoop({ ...this.ports, model, instructions }, run, () => this.tools(), {
        usage: (usage) => {
          run.result.usage = usage;
          this.emit(run, { type: 'progress' });
        },
        text: (output) => {
          run.result.output = output;
          this.emit(run, { type: 'progress', output });
        },
      });
    } catch (error) {
      outcome = run.effectPending
        ? { state: 'unknown', output: JSON.stringify({ kind: 'effect_unknown' }) }
        : run.reason === 'cancel'
          ? { state: 'cancelled', output: '' }
          : loopFailure(
              run.reason ?? (error instanceof BuiltinFailure ? error.message : 'model_error'),
            );
    }
    this.finish(run, outcome);
  }
  private finish(run: Run, outcome: LoopOutcome): void {
    if (run.done) return;
    run.done = true;
    run.stop();
    run.result = { ...run.result, ...outcome };
    if (outcome.state === 'unknown') this.emit(run, { type: 'lost', output: outcome.output });
    else if (outcome.state === 'failed') this.emit(run, { type: 'failed', output: outcome.output });
    else this.emit(run, { type: 'completed', state: outcome.state, output: outcome.output });
  }
  private emit(run: Run, event: Pick<AgentEvent, 'type' | 'state' | 'output'>): void {
    if (this.closed) return;
    const value = {
      ...event,
      ...(run.result.usage ? { usage: { ...run.result.usage } } : {}),
      ...(run.result.ran ? { ran: { ...run.result.ran } } : {}),
      taskId: run.input.taskId,
      agentId: this.ports.agentId,
      backendGen: this.backendGen,
    };
    this.listeners.forEach((listener) => listener(value));
  }
  close(): void {
    for (const run of this.tasks.values())
      if (!run.done) {
        abortLoop(this.ports, run, 'cancel');
        this.finish(run, { state: 'unknown', output: '' });
      }
    this.closed = true;
  }
}
