import { InputError } from '@ovh/core/contracts';
import type {
  AgentBackend,
  AgentSubmission,
  AgentAcceptance,
  AgentResult,
  AgentEvent,
  TaskId,
  AgentId,
  AgentLaunch,
  RequestAnswer,
  TaskText,
} from '@ovh/core/contracts';
import type { AcpAdmission } from './acp-admission';

type Entry = {
  input: AgentSubmission;
  submit: AgentBackend['submit'] | undefined;
  generation: number;
  result: AgentResult;
  remove: () => void;
  release?: () => void;
};
interface AdmissionPorts {
  backend: AgentBackend;
  admission: AcpAdmission;
  owner: string;
  limit: number;
  queueLimit: number;
  ready: (input: AgentSubmission) => boolean;
}
/** Non-ACP backends share the ACP admission budget and deferred-start policy. */
class AdmittedAgent implements AgentBackend {
  private readonly entries = new Map<TaskId, Entry>();
  private readonly listeners = new Set<(event: AgentEvent) => void>();
  private generation = 0;
  private readonly unsubscribe: () => void;
  private closed = false;
  readonly capabilities;
  constructor(private readonly ports: AdmissionPorts) {
    this.capabilities = { ...ports.backend.capabilities, maxConcurrentTasks: ports.limit };
    this.unsubscribe = ports.backend.subscribe((event) => this.receive(event));
  }
  get backendGen() {
    return this.ports.backend.backendGen;
  }
  listAgents(): AgentId[] {
    return this.ports.backend.listAgents();
  }
  startAgent(input: AgentLaunch): Promise<void> {
    return this.ports.backend.startAgent(input);
  }
  attach(id: AgentId, reference: string): Promise<void> {
    return this.ports.backend.attach(id, reference);
  }
  steerable(id: TaskId): boolean {
    return this.ports.backend.steerable?.(id) ?? this.capabilities.steer;
  }
  steer(id: TaskId, prompt: TaskText): Promise<void> {
    return this.ports.backend.steer(id, prompt);
  }
  answerRequest(answer: RequestAnswer): Promise<void> {
    return this.ports.backend.answerRequest(answer);
  }
  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private emit(entry: Entry, event: Partial<AgentEvent> & Pick<AgentEvent, 'type'>): void {
    for (const listener of this.listeners)
      listener({
        agentId: entry.input.agentId,
        taskId: entry.input.taskId,
        backendGen: this.backendGen,
        ...event,
        taskGeneration: entry.generation,
      });
  }
  private settle(entry: Entry, result: AgentResult): AgentResult {
    entry.result = { ...result, taskGeneration: entry.generation };
    if (['completed', 'failed', 'cancelled', 'unknown'].includes(result.state)) {
      entry.submit = undefined;
      entry.remove();
      const release = entry.release;
      delete entry.release;
      release?.();
    }
    return entry.result;
  }
  private receive(event: AgentEvent): void {
    const entry = this.entries.get(event.taskId);
    if (!entry || !entry.release || event.backendGen !== this.backendGen) return;
    this.emit(entry, event);
    if (['completed', 'failed', 'lost'].includes(event.type)) {
      this.settle(entry, {
        taskId: event.taskId,
        state:
          event.state ??
          (event.type === 'lost' ? 'unknown' : event.type === 'failed' ? 'failed' : 'completed'),
        output: event.output ?? entry.result.output,
      });
    }
  }
  private async begin(entry: Entry, release: () => void): Promise<void> {
    entry.release = release;
    entry.result.state = 'starting';
    this.emit(entry, { type: 'starting' });
    try {
      const { submit } = entry;
      entry.submit = undefined;
      const accepted = await (submit
        ? submit(entry.input)
        : this.ports.backend.submit(entry.input));
      if (!entry.release) return;
      entry.result = {
        ...entry.result,
        state: accepted.startState === 'confirmed' ? 'running' : 'accepted',
      };
      this.emit(entry, {
        type: 'progress',
        ...(accepted.backendSessionId
          ? { backendSessionId: accepted.backendSessionId }
          : { state: 'accepted' }),
      });
    } catch (error) {
      const output = error instanceof InputError ? error.message : entry.result.output;
      this.emit(entry, { type: 'failed', output });
      this.settle(entry, { ...entry.result, state: 'failed', output });
    }
  }
  async result(id: TaskId): Promise<AgentResult> {
    const entry = this.entries.get(id);
    if (!entry) throw new Error('Task not found');
    if (!entry.release) return entry.result;
    const before = entry.result;
    const result = await this.ports.backend.result(id);
    // A terminal event may have settled this entry during the backend read.
    return entry.result === before ? this.settle(entry, result) : entry.result;
  }
  async status(id: TaskId): Promise<AgentResult['state']> {
    const entry = this.entries.get(id);
    if (!entry) throw new Error('Task not found');
    return entry.release ? this.ports.backend.status(id) : entry.result.state;
  }
  submit(input: AgentSubmission): AgentAcceptance {
    return this.prepareSubmission()(input);
  }
  prepareSubmission(): (input: AgentSubmission) => AgentAcceptance {
    const submit = this.ports.backend.prepareSubmission?.();
    return (input) => this.accept(input, submit);
  }
  private accept(
    input: AgentSubmission,
    submit: AgentBackend['submit'] | undefined,
  ): AgentAcceptance {
    if (this.closed) throw new Error('Agent closed');
    const entry: Entry = {
      input,
      submit,
      generation: ++this.generation,
      result: { taskId: input.taskId, state: 'queued', output: '' },
      remove: () => {},
    };
    this.entries.set(input.taskId, entry);
    void Promise.resolve().then(() => this.enqueue(entry));
    return {
      state: 'accepted',
      taskId: input.taskId,
      startState: 'queued',
      taskGeneration: entry.generation,
    };
  }
  private enqueue(entry: Entry): void {
    if (entry.result.state !== 'queued' || this.closed) return;
    if (this.ports.queueLimit > 0 && this.waitingPosition(entry) >= this.ports.queueLimit) {
      this.emit(entry, { type: 'failed', rejectionCode: 'queue_capacity' });
      this.settle(entry, { ...entry.result, state: 'failed', rejectionCode: 'queue_capacity' });
      return;
    }
    entry.remove = this.ports.admission.enqueue(
      this.ports.owner,
      this.ports.limit,
      (release) => {
        void this.begin(entry, release);
      },
      () => this.ports.ready(entry.input),
    );
    if (entry.result.state === 'queued') this.emit(entry, { type: 'queued' });
  }
  private waitingPosition(entry: Entry): number {
    return [...this.entries.values()]
      .filter((item) => item.result.state === 'queued')
      .indexOf(entry);
  }
  async cancel(id: TaskId): Promise<'requested'> {
    const entry = this.entries.get(id);
    if (entry?.result.state === 'queued') {
      this.emit(entry, { type: 'completed', state: 'cancelled' });
      this.settle(entry, { ...entry.result, state: 'cancelled' });
    } else if (entry?.release) await this.ports.backend.cancel(id);
    return 'requested';
  }
  close(): void {
    this.closed = true;
    this.unsubscribe();
    for (const entry of this.entries.values()) entry.remove();
    for (const entry of this.entries.values()) {
      if (['queued', 'starting', 'running', 'accepted'].includes(entry.result.state)) {
        this.emit(entry, { type: 'lost' });
        this.settle(entry, { ...entry.result, state: 'unknown' });
      }
    }
    this.ports.backend.close();
    this.listeners.clear();
  }
}
export function admittedAgent(ports: AdmissionPorts): AgentBackend {
  return new AdmittedAgent(ports);
}
