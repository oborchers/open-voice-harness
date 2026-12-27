import type {
  AcpOutputEntry,
  AgentBackend,
  ApprovalTargetResolver,
  AgentId,
  AgentSubmission,
  AgentAcceptance,
  AgentLaunch,
  AgentModelChoice,
  AgentResult,
  AgentEvent,
  AgentProcess,
  Clock,
  Identity,
  JsonValue,
  TaskText,
  RequestAnswer,
  TaskId,
  Scheduler,
} from '@ovh/core/contracts';
import { InputError } from '@ovh/core/contracts';
import { AcpRemoteError, AgentRpc, object, text } from './rpc';
import { AcpRequests } from './requests';
import { AcpActivity } from './acp-activity';
import { acpCapabilities } from './acp-capabilities';
import { AcpSteering } from './acp-steering';
import { promptContent } from './acp-prompt';
import {
  AcpSettings,
  AcpStartupError,
  initializeParams,
  sessionRefused,
  sessionSetup,
} from './acp-session';

/** Historical Codex acceptance version, not a handshake requirement. */
export const codexAcpVersion = '2.13.0';
export class AcpAgent implements AgentBackend {
  private connectionToken = 0;
  readonly capabilities = { ...acpCapabilities, maxConcurrentTasks: 1 } as const;
  backendGen = 0;
  private session = '';
  private startTimeout = 0;
  private operationTimeout = 0;
  private requestTimeout = 0;
  private idleTimeout = 7_200_000;
  private stopIdle = () => {};
  private active: TaskId | undefined;
  private readonly tasks = new Map<TaskId, AgentResult>();
  private readonly keys = new Map<string, { fingerprint: string; acceptance: AgentAcceptance }>();
  private readonly listeners = new Set<(event: AgentEvent) => void>();
  private readonly rpc: AgentRpc;
  private readonly requests: AcpRequests;
  private activity: AcpActivity | undefined;
  private settings: AcpSettings | undefined;
  private loading = false;
  private steering = new AcpSteering(undefined);
  constructor(
    private readonly ports: {
      approvalTarget?: ApprovalTargetResolver;
      agentId: AgentId;
      process: AgentProcess;
      clock: Clock;
      ids: Identity;
      scheduler: Scheduler;
      capture?: (entry: AcpOutputEntry) => void;
      /** The model and effort saved for this agent, read when a session opens. */
      saved?: () => AgentModelChoice | undefined;
    },
  ) {
    this.rpc = new AgentRpc(
      (method, params, id) => this.incoming(method, params, id),
      ports.scheduler,
    );
    this.requests = new AcpRequests({
      ...(ports.approvalTarget ? { approvalTarget: ports.approvalTarget } : {}),
      rpc: this.rpc,
      clock: ports.clock,
      ids: ports.ids,
      emit: (request) => {
        if (this.active) {
          const task = this.result(this.active);
          if (task.state !== 'cancel_requested') task.state = 'waiting_input';
          this.tasks.set(this.active, task);
          this.emit({ type: 'request', taskId: this.active, request });
        }
      },
    });
  }
  listAgents(): AgentId[] {
    return this.session ? [this.ports.agentId] : [];
  }
  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  async startAgent(
    input: AgentLaunch,
    reference?: string,
    choice?: AgentModelChoice,
  ): Promise<void> {
    await this.open(input, async () => this.openSession(input, reference, choice));
  }
  /** Use only on a disposable adapter. Initialization never opens an ACP session. */
  async check(input: AgentLaunch): Promise<void> {
    try {
      await this.open(input, () => this.initialize());
    } finally {
      this.close();
    }
  }
  private async open(input: AgentLaunch, next: () => Promise<unknown>): Promise<void> {
    if (input.agentId !== this.ports.agentId) throw new Error('Unknown agent');
    this.close();
    this.startTimeout = input.startTimeoutMs ?? 0;
    this.operationTimeout = input.operationTimeoutMs ?? 0;
    this.requestTimeout = input.requestTimeoutMs ?? 0;
    this.idleTimeout = input.idleTimeoutMs ?? 7_200_000;
    this.backendGen++;
    this.steering = new AcpSteering(input.operationTimeoutMs);
    const token = ++this.connectionToken;
    const channel = await this.ports.process.open(input, {
      abandoned: () => token !== this.connectionToken,
      line: (line) => {
        if (token === this.connectionToken) {
          try {
            this.rpc.receive(line);
          } catch {
            this.lost();
          }
        }
      },
      lost: () => {
        if (token === this.connectionToken) this.lost();
      },
    });
    if (token !== this.connectionToken) {
      channel.close();
      throw new Error('ACP start cancelled');
    }
    this.rpc.connect(channel);
    try {
      await next();
    } catch (error) {
      if (token === this.connectionToken) this.close();
      throw error;
    }
  }
  private async initialize() {
    const init = object(await this.rpc.request('initialize', initializeParams, this.startTimeout));
    if (init['protocolVersion'] !== 1) throw new Error('Unsupported ACP revision');
    this.steering.observe(init);
    const capabilities = object(init['agentCapabilities']);
    this.ports.capture?.({ phase: 'setup', capabilities });
    return capabilities;
  }
  private async openSession(
    input: AgentLaunch,
    reference: string | undefined,
    choice: AgentModelChoice | undefined,
  ): Promise<void> {
    const capabilities = await this.initialize();
    const { method, params } = sessionSetup(input, capabilities, reference);
    this.loading = method === 'session/load';
    this.session = reference ?? '';
    this.requests.workingFolder = input.cwd;
    const settings = new AcpSettings(
      (name, values, observe) =>
        this.rpc.request(name, { sessionId: this.session, ...values }, this.startTimeout, observe),
      (entry) => this.ports.capture?.(entry),
      (ms, run) => this.ports.scheduler.after(ms, run),
    );
    this.settings = settings;
    await this.rpc
      .request(method, params, this.startTimeout, (result) => {
        this.session = reference ?? text(object(result)['sessionId']);
        this.loading = false;
        settings.ready(object(result));
      })
      .catch((error: unknown) => {
        if (reference && error instanceof AcpRemoteError) {
          const code = error.code === -32002 ? 'session_expired' : 'session_load_failed';
          throw new AcpStartupError(code, { cause: error });
        }
        throw sessionRefused(error);
      });
    if (!this.session.trim()) throw new Error('ACP session missing');
    await settings.apply(input.acpSession, choice, this.ports.saved?.());
  }
  attach(_agentId: AgentId, _reference: string): Promise<void> {
    return Promise.reject(new Error('ACP reattachment unavailable'));
  }
  steerable(taskId: TaskId): boolean {
    return this.steering.offered && this.active === taskId;
  }
  /** Added text reaches the running turn. It answers no request and grants nothing. */
  steer(taskId: TaskId, prompt: TaskText): Promise<void> {
    if (!this.steerable(taskId)) return Promise.reject(new InputError('Steering unavailable'));
    this.touch();
    return this.steering.send(this.rpc, this.session, prompt);
  }
  submit(input: AgentSubmission): AgentAcceptance {
    if (input.agentId !== this.ports.agentId || !this.session) throw new Error('Agent unavailable');
    const fingerprint = JSON.stringify([
      input.agentId,
      input.sessionId,
      input.prompt,
      input.attachments,
    ]);
    const prior = this.keys.get(input.idempotencyKey);
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new Error('Idempotency conflict');
      return prior.acceptance;
    }
    if (this.active) throw new Error('Agent busy');
    this.active = input.taskId;
    this.activity = new AcpActivity({
      ...this.ports,
      emit: (activity) => {
        if (this.active) {
          this.tasks.set(this.active, { ...this.result(this.active), activity });
          this.emit({ type: 'progress', taskId: this.active, activity });
        }
      },
    });
    this.requests.begin(this.session, input.taskId, this.backendGen, this.requestTimeout);
    const ran = this.settings!.runSettings();
    this.tasks.set(input.taskId, { taskId: input.taskId, state: 'running', output: '', ran });
    this.touch();
    const acceptance: AgentAcceptance = {
      state: 'accepted',
      taskId: input.taskId,
      startState: 'confirmed',
      backendSessionId: this.session,
    };
    this.keys.set(input.idempotencyKey, { fingerprint, acceptance });
    const generation = this.backendGen;
    void this.rpc
      .request(
        'session/prompt',
        {
          sessionId: this.session,
          prompt: promptContent(input),
        },
        this.operationTimeout,
      )
      .then(
        (result) => {
          if (generation === this.backendGen && this.active === input.taskId) {
            this.ports.capture?.({ phase: 'turn', result });
            this.finish(input.taskId, text(object(result)['stopReason']));
          }
        },
        () => {
          if (generation === this.backendGen && this.active) this.lost();
        },
      );
    return acceptance;
  }
  status(taskId: TaskId) {
    return this.tasks.get(taskId)?.state ?? 'unknown';
  }
  result(taskId: TaskId): AgentResult {
    const result = this.tasks.get(taskId) ?? { taskId, state: 'unknown', output: '' };
    const activity = this.active === taskId ? this.activity?.snapshot() : result.activity;
    return { ...result, ...(activity ? { activity } : {}) };
  }
  cancel(taskId: TaskId): 'requested' {
    if (this.active === taskId) {
      this.tasks.set(taskId, { ...this.result(taskId), state: 'cancel_requested' });
      this.requests.cancel();
      this.rpc.notify('session/cancel', { sessionId: this.session });
      this.touch();
    }
    return 'requested';
  }
  async answerRequest(answer: RequestAnswer): Promise<void> {
    await this.requests.answer(answer);
    this.touch();
    if (this.active && !this.requests.waiting) {
      const task = this.result(this.active);
      if (task.state === 'waiting_input') task.state = 'running';
      this.tasks.set(this.active, task);
    }
  }
  private incoming(method: string, params: JsonValue, id?: JsonValue): void {
    const value = object(params);
    if (value['sessionId'] !== this.session) {
      if (id !== undefined) this.rpc.unsupported(id);
      return;
    }
    if (method === 'session/update') {
      const update = object(value['update']);
      this.ports.capture?.({
        phase: this.loading ? 'history' : this.active ? 'turn' : 'setup',
        update,
      });
      if (this.loading) return;
      this.settings?.update(update);
      this.reportRun(update);
      this.requests.update(update);
      if (this.active) this.activity?.update(update);
      const content = object(update['content']);
      if (
        this.active &&
        update['sessionUpdate'] === 'agent_message_chunk' &&
        content['type'] === 'text'
      ) {
        const task = this.result(this.active);
        task.output += text(content['text']);
        this.tasks.set(this.active, task);
        this.emit({ type: 'progress', taskId: this.active, output: task.output });
      }
    } else if (id !== undefined) this.requests.receive(method, value, id);
    this.touch();
  }
  /** The agent can switch its model during a turn. */
  private reportRun(update: Record<string, JsonValue>): void {
    if (!this.active || !this.settings || update['sessionUpdate'] !== 'config_option_update')
      return;
    this.tasks.set(this.active, {
      ...this.result(this.active),
      ran: this.settings.runSettings(),
    });
    this.emit({ type: 'progress', taskId: this.active });
  }
  private finish(taskId: TaskId, reason: string): void {
    if (this.active !== taskId) return;
    this.activity?.flush();
    this.activity?.close();
    const task = this.result(taskId);
    delete task.silenceMs;
    if (task.activity) task.activity.freshness = 'historical';
    task.state =
      reason === 'cancelled' ? 'cancelled' : reason === 'end_turn' ? 'completed' : 'failed';
    this.tasks.set(taskId, task);
    this.active = undefined;
    this.stopIdle();
    this.requests.cancel();
    this.emit({
      type: task.state === 'failed' ? 'failed' : 'completed',
      taskId,
      state: task.state,
      output: task.output,
      ...(task.activity ? { activity: task.activity } : {}),
    });
  }
  private emit(event: Omit<AgentEvent, 'agentId' | 'backendGen'>): void {
    this.listeners.forEach((listener) =>
      listener({ ...event, agentId: this.ports.agentId, backendGen: this.backendGen }),
    );
  }
  private touch(): void {
    this.stopIdle();
    if (!this.active) return;
    const task = this.result(this.active);
    if (task.silenceMs !== undefined) {
      delete task.silenceMs;
      this.tasks.set(task.taskId, task);
      this.emit({ type: 'progress', taskId: this.active });
    }
    if (this.requests.waiting || this.idleTimeout === 0) return;
    this.stopIdle = this.ports.scheduler.after(this.idleTimeout, () => {
      const current = this.result(task.taskId);
      if (current.state === 'cancel_requested') this.lost();
      else {
        current.silenceMs = this.idleTimeout;
        this.tasks.set(current.taskId, current);
        this.emit({ type: 'progress', taskId: current.taskId, silenceMs: this.idleTimeout });
      }
    });
  }
  private lost(): void {
    this.stopIdle();
    this.connectionToken++;
    const taskId = this.active;
    this.activity?.flush();
    this.activity?.close();
    this.active = undefined;
    this.session = '';
    this.loading = false;
    this.settings = undefined;
    this.requests.close();
    if (taskId) {
      const task = this.result(taskId);
      if (task.activity) task.activity.freshness = 'unknown';
      this.tasks.set(taskId, { ...task, state: 'unknown' });
      this.emit({ type: 'lost', taskId, ...(task.activity ? { activity: task.activity } : {}) });
    }
    this.rpc.close();
  }
  /** Closes a finished task's agent without losing the answer to text sent just before. */
  closeWhenAnswered(): void {
    if (this.active) this.close();
    else this.steering.whenAnswered(this.ports.scheduler, () => this.close());
  }
  close(): void {
    if (this.active && this.session) {
      try {
        this.requests.cancel();
        this.rpc.notify('session/cancel', { sessionId: this.session });
      } catch {
        /* Already lost. */
      }
    }
    this.lost();
  }
}
