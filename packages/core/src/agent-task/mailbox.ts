import type { JsonValue, Task, TaskId } from '../contracts';
import { Conflict } from '../kernel-errors';
import { terminal } from './metadata';
import type { AgentTaskPorts } from './ports';

/** How one agent's tasks wait for a session. Zero switches a deadline off. */
export interface MailboxOptions {
  /** The token name that takes the tasks. A waiting task keeps it. */
  sender: string;
  waitMs: number;
  silenceMs: number;
}

/** Who takes a task: the sender name of the credential and the credential itself. */
export interface MailboxTaker {
  sender: string;
  token: string;
}

interface TaskAccess {
  task(id: TaskId): Task;
  write(id: TaskId, state: Task['state'], data: Task['data']): void;
}

/**
 * Tasks that no process runs. They wait until a session takes them, and OVH only learns what that
 * session reports. A taken task is never handed out again.
 */
export class TaskMailbox {
  private readonly timers = new Map<TaskId, () => void>();
  constructor(
    private readonly ports: AgentTaskPorts,
    private readonly tasks: TaskAccess,
  ) {}

  /** Stores an accepted task as waiting and announces that it waits. */
  accept(id: TaskId, { sender, waitMs }: MailboxOptions): void {
    const task = this.tasks.task(id);
    const until = waitMs
      ? new Date(Date.parse(this.ports.clock.now()) + waitMs).toISOString()
      : undefined;
    this.tasks.write(id, 'queued', {
      ...task.data,
      mailbox: { sender, ...(until ? { until } : {}) },
      queuedNotice: this.ports.waitingNotice ?? '',
      noticePending: true,
    });
    this.watch(id);
  }

  /** Arms the waiting deadline of a stored task, also after a restart. */
  watch(id: TaskId): void {
    const { data } = this.tasks.task(id);
    const until = data.mailbox?.until;
    if (!until) return;
    const left = Math.max(0, Date.parse(until) - Date.parse(this.ports.clock.now()));
    this.arm(id, left, () => this.expire(id));
  }

  /** False when the task no longer waits. */
  take(id: TaskId, holder: string, by: MailboxTaker, silenceMs: number): boolean {
    this.expire(id);
    const task = this.tasks.task(id);
    if (task.state !== 'queued' || !task.data.mailbox) return false;
    const data: Task['data'] = { ...task.data };
    delete data['queuedNotice'];
    this.clear(id);
    this.tasks.write(id, 'running', {
      ...data,
      principal: by.sender,
      mailbox: { ...task.data.mailbox, takenBy: by.token },
      backendSessionId: holder,
      startState: 'confirmed',
      noticePending: false,
    });
    if (silenceMs) this.arm(id, silenceMs, () => this.silent(id, silenceMs));
    return true;
  }

  /** The holder wrote about its task, so the silence starts over. */
  heard(id: TaskId, silenceMs: number): void {
    const task = this.tasks.task(id);
    if (task.state !== 'running' || !silenceMs) return;
    if (task.data['silenceMs'])
      this.tasks.write(id, task.state, { ...task.data, silenceMs: null, silenceNotice: '' });
    this.arm(id, silenceMs, () => this.silent(id, silenceMs));
  }

  /**
   * The turn whose reply answers the task, empty when no later reply can, and the background work
   * that already ran when the task was handed over.
   */
  turn(id: TaskId, turn: string, background?: string[]): void {
    const task = this.tasks.task(id);
    const { mailbox } = task.data;
    if (!mailbox) return;
    const next = { ...mailbox, turn, ...(background ? { background } : {}) };
    this.tasks.write(id, task.state, { ...task.data, mailbox: next });
  }

  /** The same answer again changes nothing. A different one is refused. */
  report(id: TaskId, outcome: 'completed' | 'failed' | 'unknown', text: string): void {
    const task = this.tasks.task(id);
    const same = task.state === outcome && task.data['output'] === text;
    if (same) return;
    if (terminal(task.state)) throw new Conflict('This task already has another result');
    this.close(id, outcome, {
      ...task.data,
      output: text,
      silenceMs: null,
      silenceNotice: '',
    });
  }

  /** Nobody can stop the session that holds a task, so its outcome is then unknown. */
  cancel(id: TaskId): void {
    const task = this.tasks.task(id);
    if (terminal(task.state) || task.state === 'unknown') return;
    this.close(id, task.state === 'queued' ? 'cancelled' : 'unknown', task.data);
  }

  stop(): void {
    this.timers.forEach((stop) => stop());
    this.timers.clear();
  }

  private expire(id: TaskId): void {
    const task = this.tasks.task(id);
    const until = task.data.mailbox?.until;
    if (task.state !== 'queued' || !until) return;
    if (Date.parse(this.ports.clock.now()) < Date.parse(until)) return;
    this.close(id, 'failed', { ...task.data, startError: this.ports.notTaken ?? '' });
  }

  private close(id: TaskId, state: Task['state'], data: Task['data']): void {
    this.clear(id);
    const details: { [key: string]: JsonValue | undefined } = { ...data, noticePending: true };
    delete details['queuedNotice'];
    this.tasks.write(id, state, details as Task['data']);
    this.ports.inputs.expireTask(id);
    this.ports.attention.ready('pause');
  }

  private silent(id: TaskId, silenceMs: number): void {
    const task = this.tasks.task(id);
    if (task.state !== 'running') return;
    // A session that waits for the user's answer is not silent.
    if (this.ports.inputs.list().some((input) => input.taskId === id)) {
      this.arm(id, silenceMs, () => this.silent(id, silenceMs));
      return;
    }
    this.tasks.write(id, task.state, {
      ...task.data,
      silenceMs,
      silenceNotice: (this.ports.silenceNotice ?? '')
        .replaceAll('{agent}', task.data.agent)
        .replaceAll('{minutes}', String(silenceMs / 60_000)),
      noticePending: true,
    });
    this.ports.attention.ready('pause');
  }

  private arm(id: TaskId, delayMs: number, run: () => void): void {
    this.clear(id);
    this.timers.set(id, this.ports.scheduler.after(delayMs, run));
  }

  private clear(id: TaskId): void {
    this.timers.get(id)?.();
    this.timers.delete(id);
  }
}
