import { useCallback, useState, type RefObject } from 'react';
import type { ConversationOrganization } from '@ovh/core/contracts';
import { Button } from './button';
import { useConversationWrites } from './conversation-queries';
import type { Ports } from './hooks';
import type { FolderCatalog } from './conversation-queries';
import type { ConversationRowActions } from './conversation-row';
import { useUndoWindow } from './use-undo-window';

const organizationSaved = {
  pin: 'Conversation pinned.',
  unpin: 'Conversation unpinned.',
  archive: 'Conversation moved to Archive.',
  restore: 'Conversation restored.',
};
type ListActionSources = Pick<ConversationRowActions, 'download' | 'copyLink' | 'remove'> & {
  api: Ports['api'];
  catalog: FolderCatalog;
  later: Ports['env']['later'];
};

export function useListActions(props: ListActionSources) {
  const writes = useConversationWrites(props.api);
  const [organizing, setOrganizing] = useState(false);
  const [notice, setNotice] = useState<{ text: string; failed?: true }>();
  // The conversation that was just archived and can be taken back.
  const [archivedId, setArchivedId] = useUndoWindow<string>(props.later);
  const organize = async (
    id: string,
    input: ConversationOrganization,
    hint = 'Open its options to try again.',
  ) => {
    const action =
      input.archived === undefined
        ? input.pinned
          ? 'pin'
          : 'unpin'
        : input.archived
          ? 'archive'
          : 'restore';
    setOrganizing(true);
    setArchivedId(undefined);
    setNotice({ text: 'Saving conversation changes…' });
    try {
      await writes.organize(id, input);
      setNotice({ text: organizationSaved[action] });
      if (input.archived) setArchivedId(id);
      return true;
    } catch {
      setNotice({
        text: `Could not ${action} this conversation. ${hint}`,
        failed: true,
      });
      return false;
    } finally {
      setOrganizing(false);
    }
  };
  const actions = {
    download: props.download,
    copyLink: props.copyLink,
    remove: props.remove,
    rename: writes.rename,
    folders: props.catalog.folders,
    organizing,
    organize,
    move: writes.move,
  };
  const undoArchive =
    archivedId === undefined
      ? undefined
      : () => void organize(archivedId, { archived: false }, 'Open Archive to try again.');
  return { actions, notice, undoArchive };
}

export function OrganizationNotice({
  notice,
  undo,
  focus,
}: {
  notice: ReturnType<typeof useListActions>['notice'];
  undo: (() => void) | undefined;
  /** Stays in place when the Undo key leaves with its offer, so it takes the focus. */
  focus: RefObject<HTMLElement | null>;
}) {
  // A focused Undo leaves when its time is up, and the focus must not be lost with it.
  const keepFocus = useCallback(
    (key: HTMLButtonElement) => () => {
      if (key === key.ownerDocument.activeElement) focus.current?.focus();
    },
    [focus],
  );
  return (
    <>
      <div className="flex items-center gap-1">
        <p
          role="status"
          className={
            notice && !notice.failed ? 'min-w-0 flex-1 px-3 py-2 text-sm text-muted' : 'sr-only'
          }
        >
          {notice?.failed ? '' : notice?.text}
        </p>
        {undo && (
          <Button
            ref={keepFocus}
            variant="ghost"
            size="sm"
            className="pointer-coarse:h-11"
            onClick={undo}
          >
            Undo
          </Button>
        )}
      </div>
      {notice?.failed && (
        <p role="alert" className="px-3 py-2 text-sm text-bad">
          {notice.text}
        </p>
      )}
    </>
  );
}
