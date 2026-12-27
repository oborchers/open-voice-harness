import type { MessageView, Task } from '../contracts';

export function requestId(view: MessageView): string | undefined {
  return (
    view.details.requestId ??
    (view.details.originId?.startsWith('req_') ? view.details.originId : undefined)
  );
}

export function taskNotice(view: MessageView) {
  const task = JSON.parse(view.details.text) as Task;
  const { data } = task;
  return {
    taskId: view.details.originId,
    agent: data.agent,
    title: data.title.slice(0, 80),
    ...(data.topic ? { topic: data.topic } : {}),
    state: task.state,
    ...(typeof data['startError'] === 'string'
      ? { startError: data['startError'].slice(0, 120) }
      : {}),
  };
}
