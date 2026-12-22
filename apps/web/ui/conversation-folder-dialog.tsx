import { useState, type ReactNode } from 'react';
import { Dialog } from 'radix-ui';
import type { Conversation, ConversationFolder } from '@ovh/core/contracts';
import { ApiError } from '../platform/api';
import { Button } from './button';
import { useLayer } from './layers';

const field = 'mt-1 min-h-11 w-full rounded-lg border border-muted bg-bg px-3 text-base';

interface DialogAction {
  close: () => void;
  restoreFocus: () => void;
}

function FolderDialog({
  action,
  heading,
  children,
  label,
  save,
}: {
  action: DialogAction;
  heading: string;
  children: ReactNode;
  label: string;
  save: (() => Promise<void>) | undefined;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  async function submit() {
    if (!save || saving) return;
    setSaving(true);
    setError('');
    try {
      await save();
      action.close();
    } catch (reason) {
      setError(
        reason instanceof ApiError && reason.reason ? reason.reason : 'Could not save. Try again.',
      );
      setSaving(false);
    }
  }
  useLayer(() => {
    if (saving) return false;
    action.close();
    return true;
  });
  return (
    <Dialog.Root open onOpenChange={(open) => !open && !saving && action.close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-50 max-h-[90dvh] w-[min(26rem,92vw)] -translate-1/2 overflow-y-auto rounded-2xl bg-raise p-6 text-ink shadow-xl"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            action.restoreFocus();
          }}
        >
          <Dialog.Title className="text-lg font-semibold">{heading}</Dialog.Title>
          <form
            className="mt-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <fieldset disabled={saving}>{children}</fieldset>
            {error && (
              <p role="alert" className="mt-2 text-sm text-bad">
                {error}
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <Dialog.Close asChild>
                <Button disabled={saving}>Cancel</Button>
              </Dialog.Close>
              <Button type="submit" variant="primary" disabled={!save || saving}>
                {saving ? 'Saving…' : label}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function FolderNameDialog({
  action,
  folder,
  save,
}: {
  action: DialogAction;
  folder?: ConversationFolder;
  save: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(folder?.name ?? '');
  const value = name.trim();
  const tooLong = Array.from(value).length > 120;
  return (
    <FolderDialog
      action={action}
      heading={folder ? 'Rename folder' : 'New folder'}
      label={folder ? 'Save' : 'Create folder'}
      save={value && !tooLong ? () => save(value) : undefined}
    >
      <label className="block text-sm" htmlFor="folder-name">
        Folder name
      </label>
      <input
        id="folder-name"
        className={field}
        value={name}
        aria-invalid={tooLong || undefined}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setName(event.currentTarget.value)}
      />
      {tooLong && (
        <p role="status" className="mt-2 text-sm text-bad">
          Use up to 120 characters.
        </p>
      )}
    </FolderDialog>
  );
}

export function MoveConversationDialog({
  action,
  conversation,
  folders,
  move,
}: {
  action: DialogAction;
  conversation: Conversation;
  folders: ConversationFolder[];
  move: (id: string, folderId: number | null) => Promise<void>;
}) {
  const current = conversation.conversationFolder?.id ?? null;
  const [destination, setDestination] = useState(current);
  return (
    <FolderDialog
      action={action}
      heading="Move conversation"
      label={destination === null && current !== null ? 'Remove from folder' : 'Move'}
      save={destination === current ? undefined : () => move(conversation.id, destination)}
    >
      <label className="block text-sm" htmlFor="conversation-folder">
        Destination
      </label>
      <select
        id="conversation-folder"
        className={field}
        value={destination ?? ''}
        onChange={(event) =>
          setDestination(event.currentTarget.value ? Number(event.currentTarget.value) : null)
        }
      >
        <option value="">No folder</option>
        {folders.map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </FolderDialog>
  );
}
