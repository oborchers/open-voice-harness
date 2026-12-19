import { Eraser, Undo2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { IconButton } from './button';
import type { Draft } from './use-draft';

/** How long a cleared text can be brought back. */
const undoWindowMs = 10_000;

interface Cleared {
  text: string;
  start: number;
  end: number;
  /** The draft key right after clearing; any later change of the draft ends the undo. */
  key?: string;
}

const textarea = (row: RefObject<HTMLElement | null>) =>
  row.current?.querySelector<HTMLTextAreaElement>('textarea') ?? null;

/**
 * Clears the text without a question and offers to bring it back for a short time. The undo ends at
 * the next input, a send, another conversation or when the time is up. Attachments stay as they are.
 */
export function useClearUndo(
  draft: Draft,
  row: RefObject<HTMLElement | null>,
  later: (work: () => void, milliseconds?: number) => () => void,
) {
  const [cleared, setCleared] = useState<Cleared>();
  const restore = useRef<Cleared>(undefined);
  useEffect(() => {
    if (!cleared) return;
    if (cleared.key === undefined) setCleared({ ...cleared, key: draft.key });
    else if (cleared.key !== draft.key) setCleared(undefined);
  }, [cleared, draft.key]);
  const active = cleared !== undefined;
  useEffect(() => {
    if (!active) return;
    return later(() => setCleared(undefined), undoWindowMs);
  }, [active, later]);
  // The caret returns once the restored text is in the field.
  useLayoutEffect(() => {
    const target = restore.current;
    const field = textarea(row);
    if (!target || !field || field.value !== target.text) return;
    restore.current = undefined;
    field.focus();
    field.setSelectionRange(target.start, target.end);
  }, [draft.text, row]);
  return {
    undoable: active,
    clear: () => {
      const field = textarea(row);
      setCleared({
        text: draft.text,
        start: field?.selectionStart ?? draft.text.length,
        end: field?.selectionEnd ?? draft.text.length,
      });
      draft.write('');
      field?.focus();
    },
    undo: () => {
      if (!cleared) return;
      restore.current = cleared;
      setCleared(undefined);
      draft.write(cleared.text);
    },
  };
}

export type ClearUndo = ReturnType<typeof useClearUndo>;

/** The key left of the model icon: clear the text, or take the clearing back. */
export function ClearKey({
  clearing,
  text,
  wide,
  disabled,
}: {
  clearing: ClearUndo;
  /** The draft has text. */
  text: boolean;
  /** The text uses the full width, so the keys sit in their own row. */
  wide: boolean;
  disabled: boolean;
}) {
  if (clearing.undoable)
    return (
      <IconButton label="Undo clear" disabled={disabled} onClick={clearing.undo}>
        <Undo2 className="size-5" />
      </IconButton>
    );
  if (!wide || !text) return null;
  return (
    <IconButton label="Clear text" disabled={disabled} onClick={clearing.clear}>
      <Eraser className="size-5" />
    </IconButton>
  );
}
