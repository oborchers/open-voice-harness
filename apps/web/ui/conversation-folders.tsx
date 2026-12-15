import { useEffect, useRef, useState, type RefObject } from 'react';
import { Folder, FolderPlus, Pencil, Trash2 } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import type { ConversationFolder } from '@ovh/core/contracts';
import { ApiError, type Api } from '../platform/api';
import { ConversationOptions, optionItem } from './conversation-options';
import { FolderNameDialog } from './conversation-folder-dialog';

async function readFolders(api: Api) {
  const folders: ConversationFolder[] = [];
  let cursor: number | undefined;
  do {
    const page = await api.conversationFolders(cursor);
    folders.push(...page.folders);
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  return folders;
}

export function useConversationFolders(api: Api, visible: boolean) {
  const [folders, setFolders] = useState<ConversationFolder[]>();
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!visible) return;
    let valid = true;
    readFolders(api).then(
      (items) => {
        if (!valid) return;
        setFolders(items);
        setFailed(false);
      },
      () => valid && setFailed(true),
    );
    return () => {
      valid = false;
    };
  }, [api, visible, revision]);
  return {
    folders: folders?.slice().sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id),
    failed,
    reload: () => setRevision((value) => value + 1),
    async create(name: string) {
      const item = await api.createConversationFolder(name);
      setFolders((items) => [...(items ?? []).filter(({ id }) => id !== item.id), item]);
      setRevision((value) => value + 1);
    },
    async rename(id: number, name: string) {
      const item = await api.renameConversationFolder(id, name);
      setFolders((items) => items?.map((folder) => (folder.id === item.id ? item : folder)));
      setRevision((value) => value + 1);
    },
    async remove(id: number) {
      await api.deleteConversationFolder(id);
      setFolders((items) => items?.filter((item) => item.id !== id));
      setRevision((value) => value + 1);
    },
  };
}

export type FolderCatalog = ReturnType<typeof useConversationFolders>;

export function FolderIndex({
  catalog,
  open,
  lastOpened,
}: {
  catalog: FolderCatalog;
  open: (id: number) => void;
  lastOpened: RefObject<number | undefined>;
}) {
  const [creating, setCreating] = useState(false);
  const add = useRef<HTMLButtonElement>(null);
  const last = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (lastOpened.current === undefined) return;
    (last.current ?? add.current)?.focus();
    lastOpened.current = undefined;
  }, [lastOpened]);
  return (
    <section aria-label="Conversation folders">
      <div className="flex items-center justify-between gap-2 pl-3">
        <h2 className="text-xs font-semibold text-muted">Folders</h2>
        <button
          ref={add}
          type="button"
          className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg px-2 text-sm text-muted hover:bg-soft hover:text-ink pointer-coarse:min-h-11"
          onClick={() => setCreating(true)}
        >
          <FolderPlus aria-hidden="true" className="size-4" /> New folder
        </button>
      </div>
      {!catalog.folders && !catalog.failed && (
        <p role="status" className="px-3 py-2 text-xs text-muted">
          Loading folders…
        </p>
      )}
      {catalog.failed && (
        <div className="px-3 py-2 text-sm">
          <p role="alert" className="text-bad">
            Folders could not be loaded.
          </p>
          <button
            type="button"
            className="min-h-11 cursor-pointer underline"
            onClick={catalog.reload}
          >
            Try again
          </button>
        </div>
      )}
      <ul>
        {catalog.folders?.map((folder) => (
          <FolderRow
            key={folder.id}
            folder={folder}
            catalog={catalog}
            open={open}
            restoreTarget={folder.id === lastOpened.current ? last : undefined}
            focusAdd={() => add.current?.focus()}
          />
        ))}
      </ul>
      {creating && (
        <FolderNameDialog
          action={{ close: () => setCreating(false), restoreFocus: () => add.current?.focus() }}
          save={(name) => catalog.create(name)}
        />
      )}
    </section>
  );
}

function FolderRow({
  folder,
  catalog,
  open,
  restoreTarget,
  focusAdd,
}: {
  folder: ConversationFolder;
  catalog: FolderCatalog;
  open: (id: number) => void;
  restoreTarget: RefObject<HTMLButtonElement | null> | undefined;
  focusAdd: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const openingRename = useRef(false);
  const [renaming, setRenaming] = useState(false);
  const { deleting, error, remove } = useFolderRemoval(() => catalog.remove(folder.id), focusAdd);
  return (
    <li>
      <div className="flex items-center rounded-lg hover:bg-soft">
        <button
          ref={restoreTarget}
          type="button"
          title={folder.name}
          className="flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-3 px-3 text-left text-sm pointer-coarse:min-h-11"
          onClick={() => open(folder.id)}
        >
          <Folder aria-hidden="true" className="size-4 shrink-0 text-muted" />
          <span className="truncate">{folder.name}</span>
        </button>
        <ConversationOptions
          label={`Options for folder ${folder.name}`}
          trigger={trigger}
          openingDialog={openingRename}
          disabled={deleting}
        >
          <DropdownMenu.Item
            className={optionItem}
            onSelect={() => {
              openingRename.current = true;
              setRenaming(true);
            }}
          >
            <Pencil aria-hidden="true" className="size-4" /> Rename folder
          </DropdownMenu.Item>
          <DropdownMenu.Item className={`${optionItem} text-bad`} onSelect={() => void remove()}>
            <Trash2 aria-hidden="true" className="size-4" /> Delete folder
          </DropdownMenu.Item>
        </ConversationOptions>
      </div>
      {deleting && (
        <p role="status" className="px-3 pb-2 text-xs text-muted">
          Deleting folder…
        </p>
      )}
      {error && (
        <p role="alert" className="px-3 pb-2 text-xs text-bad">
          {error}
        </p>
      )}
      {renaming && (
        <FolderNameDialog
          action={{ close: () => setRenaming(false), restoreFocus: () => trigger.current?.focus() }}
          folder={folder}
          save={(name) => catalog.rename(folder.id, name)}
        />
      )}
    </li>
  );
}

function useFolderRemoval(deleteFolder: () => Promise<void>, focusAdd: () => void) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  async function remove() {
    setDeleting(true);
    setError('');
    try {
      await deleteFolder();
      focusAdd();
    } catch (reason) {
      setError(
        reason instanceof ApiError && reason.reason
          ? reason.reason
          : 'Could not delete the folder. Try again.',
      );
      setDeleting(false);
    }
  }
  return { deleting, error, remove };
}
