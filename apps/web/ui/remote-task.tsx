import { useState } from 'react';
import type { RemoteTaskStatus } from '@ovh/core/contracts';
import { Button } from './button';
import { ConfirmDialog } from './delete-dialog';
import { inboxTime } from './inbox-time';
import type { RemoteTasks } from './remote-task-queries';

const longQuiet = 60 * 60 * 1000;

/** Only a task without a change for an hour says how long it runs and when it last answered. */
function since(task: RemoteTaskStatus, readAt: number): string | undefined {
  if (readAt - Date.parse(task.changedAt) <= longQuiet) return;
  const answered = task.lastAnsweredAt
    ? `last answer ${inboxTime(task.lastAnsweredAt)}`
    : 'no answer yet';
  return `Running since ${inboxTime(task.startedAt)} · ${answered}`;
}

export function RemoteTaskControls({
  task,
  remote,
}: {
  task: RemoteTaskStatus;
  remote: RemoteTasks;
}) {
  const [asking, setAsking] = useState(false);
  const line = since(task, remote.readAt);
  const ending = remote.ending === task.callId;
  return (
    <div className="flex flex-col items-start gap-2 pt-1 pb-3">
      {line && <p className="text-xs text-muted [overflow-wrap:anywhere]">{line}</p>}
      {remote.failed === task.callId && (
        <p role="alert" className="text-xs text-bad">
          Couldn’t end the task.
        </p>
      )}
      <Button size="md" variant="outline" disabled={ending} onClick={() => setAsking(true)}>
        {ending ? 'Ending…' : 'End task'}
      </Button>
      <ConfirmDialog
        close={() => setAsking(false)}
        question={
          asking
            ? {
                title: 'End task?',
                explanation: (
                  <p className="[overflow-wrap:anywhere]">
                    OVH asks {task.server} to cancel {task.tool} and stops following it. Work that
                    already ran is not undone.
                  </p>
                ),
                dismiss: 'Keep task',
                action: 'End task',
                confirm: () => {
                  setAsking(false);
                  remote.end(task.callId);
                },
              }
            : undefined
        }
      />
    </div>
  );
}
