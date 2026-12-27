import { parseId } from '../contracts';
import type { Record as StateRecord, Task } from '../contracts';

/** The wording of a task notice: the whole task as it is when the notice is made. */
export function taskNoticeText(task: Task): string {
  return JSON.stringify(task);
}

/** A delivered notice confirms only the state it was worded from, never a newer one. */
export function confirmTaskNotice(
  store: { record(id: string): StateRecord | undefined; putRecord(record: Task): void },
  id: string,
  text: string,
): void {
  const task = store.record(parseId('task', id));
  if (task && 'conversationId' in task && taskNoticeText(task) === text)
    store.putRecord({ ...task, data: { ...task.data, noticePending: false } });
}
