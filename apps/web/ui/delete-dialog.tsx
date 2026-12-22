import { AlertDialog } from 'radix-ui';
import type { Task } from '@ovh/core/contracts';
import { fields, text } from '../state/json';
import type { Conversation } from '@ovh/core/contracts';
import { Button } from './button';
import { useLayer } from './layers';
import { displayTitle } from './title';

export interface Deletion {
  conversation: Conversation;
  busy?: Task[];
  failed?: boolean;
}

function Explanation({ deletion }: { deletion: Deletion }) {
  if (deletion.busy)
    return (
      <>
        <p>Finish or cancel these tasks before deleting:</p>
        <ul className="mt-2 list-disc pl-5">
          {deletion.busy.map((task) => (
            <li key={task.id}>{text(fields(task.data)['title']) || 'Agent task'}</li>
          ))}
        </ul>
      </>
    );
  if (deletion.failed) return <p>The conversation could not be deleted. Try again.</p>;
  return (
    <p>
      “{displayTitle(deletion.conversation.title, deletion.conversation.titleSource)}” and its
      transcript are removed permanently.
    </p>
  );
}

export function DeleteDialog({
  deletion,
  confirm,
  close,
}: {
  deletion: Deletion | undefined;
  confirm: (conversation: Conversation) => void;
  close: () => void;
}) {
  useLayer(close, !!deletion);
  return (
    <AlertDialog.Root open={!!deletion} onOpenChange={(next) => !next && close()}>
      {deletion && (
        <AlertDialog.Portal>
          <AlertDialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
          <AlertDialog.Content className="fixed top-1/2 left-1/2 z-50 w-[min(26rem,92vw)] -translate-1/2 rounded-2xl border border-line bg-raise p-6 shadow-xl">
            <AlertDialog.Title className="text-lg font-semibold">
              {deletion.busy ? 'Tasks are still running' : 'Delete conversation?'}
            </AlertDialog.Title>
            <AlertDialog.Description asChild>
              <div className="mt-2 text-sm text-muted">
                <Explanation deletion={deletion} />
              </div>
            </AlertDialog.Description>
            <div className="mt-6 flex justify-end gap-2">
              <AlertDialog.Cancel asChild>
                <Button>{deletion.busy ? 'Close' : 'Cancel'}</Button>
              </AlertDialog.Cancel>
              {!deletion.busy && (
                <Button variant="danger" onClick={() => confirm(deletion.conversation)}>
                  Delete
                </Button>
              )}
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      )}
    </AlertDialog.Root>
  );
}
