import type { Store } from '@ovh/core';
import type { Call, Task } from '@ovh/core/contracts';
import { submittedTask } from '../ingress/trace-links';
import { known, object } from './telemetry-stages';

export type WorkStore = Pick<Store, 'record' | 'calls'>;

/** The stored records behind one step, up to the call or task that the work began with. */
export interface Link {
  root: string;
  message?: string;
  attempt?: string;
}

const rememberedTasks = 256;

function messageRoot(store: WorkStore, id: string): Link | undefined {
  const data = object(store.record(id)?.data);
  const origin = data['originId'] ?? data['requestId'];
  if (known(origin, 'call') || known(origin, 'task')) return { root: origin, message: id };
  if (typeof origin !== 'string' || !origin.startsWith('req_')) return;
  const task = object(object(store.record(origin)?.data)['input'])['taskId'];
  if (known(task, 'task')) return { root: task, message: id };
}

/** A message that belongs to no call or task, such as a notice of another sender, links to none. */
export function linkOf(store: WorkStore, ref: string): Link | undefined {
  if (ref.startsWith('call_') || ref.startsWith('task_')) return { root: ref };
  if (ref.startsWith('msg_')) return messageRoot(store, ref);
  const message = object(store.record(ref)?.data)['messageId'];
  if (!known(message, 'msg')) return;
  const link = messageRoot(store, message);
  return link && { ...link, attempt: ref };
}

/** A task runs under the `agent_submit` call that started it, else under its own ID. */
export class Operations {
  private readonly tasks = new Map<string, string>();
  constructor(private readonly store: WorkStore) {}
  /** Whether the ID is known without looking at the calls of the conversation. */
  settled(root: string): boolean {
    return !root.startsWith('task_') || this.tasks.has(root);
  }
  learn(call: Call): void {
    const task = submittedTask(call);
    if (task) this.remember(task, call.id);
  }
  of(root: string): string {
    if (!root.startsWith('task_')) return root;
    const remembered = this.tasks.get(root);
    if (remembered) return remembered;
    // Only a task from before this process, or one without a tool call, is searched once.
    const task = this.store.record(root) as Task | undefined;
    const call = (task && this.submitter(task)) ?? root;
    this.remember(root, call);
    return call;
  }
  private remember(task: string, operation: string): void {
    if (this.tasks.size >= rememberedTasks) this.tasks.delete(this.tasks.keys().next().value!);
    this.tasks.set(task, operation);
  }
  private submitter(task: Task): string | undefined {
    return this.store.calls(task.sessionId).find((call: Call) => submittedTask(call) === task.id)
      ?.id;
  }
}
