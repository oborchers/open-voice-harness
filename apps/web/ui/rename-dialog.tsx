import { useState, type RefObject } from 'react';
import { Dialog } from 'radix-ui';
import { Button } from './button';
import { useLayer } from './layers';

export function RenameDialog({
  initial,
  save,
  close,
  trigger,
}: {
  initial: string;
  save: (title: string) => Promise<void>;
  close: () => void;
  trigger: RefObject<HTMLButtonElement | null>;
}) {
  const { title, setTitle, saving, failed, tooLong, canSave, submit } = useRename(
    initial,
    save,
    close,
  );
  useLayer(() => {
    if (saving) return false;
    close();
    return true;
  });
  return (
    <Dialog.Root open onOpenChange={(open) => !open && !saving && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-50 w-[min(26rem,92vw)] -translate-1/2 rounded-2xl bg-raise p-6 text-ink shadow-xl"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
          }}
        >
          <Dialog.Title className="text-lg font-semibold">Rename conversation</Dialog.Title>
          <form
            className="mt-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <label className="block text-sm" htmlFor="conversation-title">
              Title
            </label>
            <input
              id="conversation-title"
              type="text"
              value={title}
              readOnly={saving}
              aria-invalid={tooLong || undefined}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setTitle(event.currentTarget.value)}
              className="mt-1 min-h-11 w-full rounded-lg border border-muted bg-bg px-3 text-base focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink focus-visible:outline-solid"
            />
            {tooLong && (
              <p role="status" className="mt-2 text-sm text-bad">
                Use up to 120 characters.
              </p>
            )}
            {failed && (
              <p role="alert" className="mt-2 text-sm text-bad">
                Could not save the title. Try again.
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <Dialog.Close asChild>
                <Button disabled={saving}>Cancel</Button>
              </Dialog.Close>
              <Button type="submit" variant="primary" disabled={!canSave}>
                {saving ? 'Saving…' : 'Save'}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function useRename(initial: string, save: (title: string) => Promise<void>, close: () => void) {
  const [title, setTitle] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const trimmed = title.trim();
  const tooLong = Array.from(trimmed).length > 120;
  const canSave = !!trimmed && !tooLong && !saving;
  const submit = async () => {
    if (!canSave) return;
    setSaving(true);
    setFailed(false);
    try {
      await save(trimmed);
      close();
    } catch {
      setFailed(true);
      setSaving(false);
    }
  };
  return { title, setTitle, saving, failed, tooLong, canSave, submit };
}
