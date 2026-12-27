import { AlertDialog } from 'radix-ui';
import type { ReactNode } from 'react';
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
  const question = deletion && {
    title: deletion.busy ? 'Tasks are still running' : 'Delete conversation?',
    explanation: <Explanation deletion={deletion} />,
    dismiss: deletion.busy ? 'Close' : 'Cancel',
    confirm: deletion.busy ? undefined : () => confirm(deletion.conversation),
  };
  return <ConfirmDialog question={question} close={close} />;
}

export interface Question {
  title: string;
  explanation: ReactNode;
  dismiss?: string;
  /** The word of the confirming button, "Delete" if unset. */
  action?: string;
  /** Absent while there is nothing to confirm. */
  confirm: (() => void) | undefined;
}

/** Asks before something is removed or ended for good. */
export function ConfirmDialog({
  question,
  close,
}: {
  question: Question | undefined;
  close: () => void;
}) {
  useLayer(close, !!question);
  return (
    <AlertDialog.Root open={!!question} onOpenChange={(next) => !next && close()}>
      {question && (
        <AlertDialog.Portal>
          <AlertDialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
          <AlertDialog.Content className="fixed top-1/2 left-1/2 z-50 w-[min(26rem,92vw)] -translate-1/2 rounded-2xl border border-line bg-raise p-6 shadow-xl">
            <AlertDialog.Title className="text-lg font-semibold">
              {question.title}
            </AlertDialog.Title>
            <AlertDialog.Description asChild>
              <div className="mt-2 text-sm text-muted">{question.explanation}</div>
            </AlertDialog.Description>
            <div className="mt-6 flex justify-end gap-2">
              <AlertDialog.Cancel asChild>
                <Button>{question.dismiss ?? 'Cancel'}</Button>
              </AlertDialog.Cancel>
              {question.confirm && (
                <Button variant="danger" onClick={question.confirm}>
                  {question.action ?? 'Delete'}
                </Button>
              )}
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      )}
    </AlertDialog.Root>
  );
}
