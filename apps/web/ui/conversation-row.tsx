import { useRef, useState } from 'react';
import type { RefObject } from 'react';
import { DropdownMenu } from 'radix-ui';
import {
  Archive,
  ArchiveRestore,
  Download,
  FolderInput,
  Link,
  Pencil,
  Pin,
  PinOff,
  Trash2,
} from 'lucide-react';
import type {
  Conversation,
  ConversationFolder,
  ConversationOrganization,
} from '@ovh/core/contracts';
import { cn } from './cn';
import { displayTitle } from './title';
import { ConversationOptions, optionItem } from './conversation-options';
import { RenameDialog } from './rename-dialog';
import { MoveConversationDialog } from './conversation-folder-dialog';

const downloadStatus = {
  idle: '',
  busy: 'Preparing download…',
  failed: 'Could not download. Try Download Markdown again.',
  done: 'Download started.',
};
type DownloadStatus = keyof typeof downloadStatus;

/** Navigation can close while the file is being prepared. Keep feedback by conversation. */
export function useConversationDownload(download: (id: string) => Promise<void>) {
  const [statuses, setStatuses] = useState<Record<string, DownloadStatus>>({});
  const start = async (id: string) => {
    const update = (status: DownloadStatus) =>
      setStatuses((previous) => ({ ...previous, [id]: status }));
    update('busy');
    try {
      await download(id);
      update('done');
    } catch {
      update('failed');
    }
  };
  return { statuses, start };
}

export interface ConversationRowActions {
  download: ReturnType<typeof useConversationDownload>;
  remove: (conversation: Conversation) => void;
  /** Copies the link to one conversation; true when it was copied. */
  copyLink: (id: string) => Promise<boolean>;
  rename: (id: string, title: string) => Promise<void>;
  folders: ConversationFolder[] | undefined;
  move: (id: string, folderId: number | null) => Promise<void>;
  restoreFocus?: () => void;
  restoreAfterMove?: () => void;
  organizing: boolean;
  organize: (id: string, input: ConversationOrganization) => Promise<boolean>;
}
type RowAction = ConversationRowActions & { conversation: Conversation };

function DownloadItem({ id, download }: { id: string; download: RowAction['download'] }) {
  return (
    <DropdownMenu.Item
      className={cn(optionItem, 'data-disabled:cursor-default data-disabled:text-muted')}
      disabled={download.statuses[id] === 'busy'}
      onSelect={() => void download.start(id)}
    >
      <Download aria-hidden="true" className="size-4 shrink-0" /> Download Markdown
    </DropdownMenu.Item>
  );
}

function OrganizationItems({
  conversation,
  disabled,
  change,
}: {
  conversation: Conversation;
  disabled: boolean;
  change: (input: ConversationOrganization) => Promise<void>;
}) {
  return (
    <>
      <DropdownMenu.Item
        className={optionItem}
        disabled={disabled}
        onSelect={() => void change({ pinned: !conversation.pinned })}
      >
        {conversation.pinned ? (
          <PinOff aria-hidden="true" className="size-4" />
        ) : (
          <Pin aria-hidden="true" className="size-4" />
        )}
        {conversation.pinned ? 'Unpin' : 'Pin to top'}
      </DropdownMenu.Item>
      <DropdownMenu.Item
        className={optionItem}
        disabled={disabled}
        onSelect={() => void change({ archived: !conversation.archived })}
      >
        {conversation.archived ? (
          <ArchiveRestore aria-hidden="true" className="size-4" />
        ) : (
          <Archive aria-hidden="true" className="size-4" />
        )}
        {conversation.archived ? 'Restore from archive' : 'Archive conversation'}
      </DropdownMenu.Item>
    </>
  );
}

type MenuAction = Omit<RowAction, 'copyLink'> & { copyLink: (id: string) => void };

function CopyLinkItem({ copy }: { copy: () => void }) {
  return (
    <DropdownMenu.Item className={optionItem} onSelect={copy}>
      <Link aria-hidden="true" className="size-4 shrink-0" /> Copy link
    </DropdownMenu.Item>
  );
}

function ConversationDialogs({
  editing,
  close,
  conversation,
  folders,
  move,
  rename,
  moved,
  trigger,
  restoreAfterMove,
}: {
  editing: 'move' | 'rename' | undefined;
  close: () => void;
  conversation: Conversation;
  folders: ConversationFolder[] | undefined;
  move: RowAction['move'];
  rename: RowAction['rename'];
  moved: RefObject<boolean>;
  trigger: RefObject<HTMLButtonElement | null>;
  restoreAfterMove: (() => void) | undefined;
}) {
  if (editing === 'move')
    return (
      <MoveConversationDialog
        action={{
          close,
          restoreFocus: () => {
            if (moved.current && restoreAfterMove) restoreAfterMove();
            else trigger.current?.focus();
          },
        }}
        conversation={conversation}
        folders={folders ?? []}
        move={async (id, folderId) => {
          await move(id, folderId);
          moved.current = true;
        }}
      />
    );
  if (editing === 'rename')
    return (
      <RenameDialog
        initial={displayTitle(conversation.title, conversation.titleSource)}
        save={(title) => rename(conversation.id, title)}
        close={close}
        trigger={trigger}
      />
    );
  return null;
}

function ConversationMenu({
  conversation,
  download,
  copyLink,
  remove,
  rename,
  folders,
  move,
  restoreFocus,
  restoreAfterMove,
  organize,
  organizing,
}: MenuAction) {
  const trigger = useRef<HTMLButtonElement>(null);
  const openingDialog = useRef(false);
  const moved = useRef(false);
  const [editing, setEditing] = useState<'move' | 'rename'>();
  const edit = (action: 'move' | 'rename') => {
    openingDialog.current = true;
    moved.current = false;
    setEditing(action);
  };
  const change = async (input: ConversationOrganization) => {
    const saved = await organize(conversation.id, input);
    if (saved && input.archived !== undefined && trigger.current?.matches(':focus'))
      restoreFocus?.();
  };
  return (
    <>
      <ConversationOptions
        label={`Options for ${displayTitle(conversation.title, conversation.titleSource)}`}
        trigger={trigger}
        openingDialog={openingDialog}
        quiet
      >
        <CopyLinkItem copy={() => copyLink(conversation.id)} />
        <DownloadItem id={conversation.id} download={download} />
        <DropdownMenu.Item className={optionItem} onSelect={() => edit('rename')}>
          <Pencil aria-hidden="true" className="size-4 shrink-0" /> Rename
        </DropdownMenu.Item>
        {(!!folders?.length || conversation.conversationFolder) && (
          <DropdownMenu.Item className={optionItem} onSelect={() => edit('move')}>
            <FolderInput aria-hidden="true" className="size-4 shrink-0" /> Move to folder
          </DropdownMenu.Item>
        )}
        <OrganizationItems conversation={conversation} disabled={organizing} change={change} />
        <DropdownMenu.Separator className="my-1 border-t border-line" />
        <DropdownMenu.Item
          className={cn(optionItem, 'text-bad')}
          onSelect={() => remove(conversation)}
        >
          <Trash2 className="size-4" /> Delete
        </DropdownMenu.Item>
      </ConversationOptions>
      <ConversationDialogs
        {...{ editing, conversation, folders, move, rename, moved, trigger, restoreAfterMove }}
        close={() => setEditing(undefined)}
      />
    </>
  );
}

export function ConversationRow({
  conversation,
  current,
  open,
  ...actions
}: RowAction & {
  current: boolean;
  open: (id: string) => void;
}) {
  const status = actions.download.statuses[conversation.id] ?? 'idle';
  const [copied, setCopied] = useState<'done' | 'failed'>();
  const copyLink = async (id: string) => setCopied((await actions.copyLink(id)) ? 'done' : 'failed');
  return (
    <li>
      <div className={cn('group flex items-center rounded-lg hover:bg-soft', current && 'bg-soft')}>
        <button
          type="button"
          aria-current={current ? 'page' : undefined}
          className="flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-2 px-3 text-left text-sm pointer-coarse:min-h-11"
          onClick={() => open(conversation.id)}
        >
          {conversation.pinned && (
            <>
              <Pin aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
              <span className="sr-only">Pinned:</span>
            </>
          )}
          <span className="min-w-0 py-1">
            <span className="block truncate">
              {displayTitle(conversation.title, conversation.titleSource)}
            </span>
            {conversation.archived && conversation.conversationFolder && (
              <span className="block truncate text-xs text-muted">
                {conversation.conversationFolder.name}
              </span>
            )}
          </span>
        </button>
        <ConversationMenu
          conversation={conversation}
          {...actions}
          copyLink={(id) => void copyLink(id)}
        />
      </div>
      <p
        role="status"
        className={cn(
          status === 'idle' || status === 'done' ? 'sr-only' : 'px-3 pb-2 text-xs',
          status === 'failed' ? 'text-bad' : 'text-muted',
        )}
      >
        {downloadStatus[status]}
      </p>
      <p
        role="status"
        className={copied === 'failed' ? 'px-3 pb-2 text-xs text-bad' : 'sr-only'}
      >
        {copied === 'done' && 'Link copied.'}
        {copied === 'failed' && 'Could not copy the link. Try Copy link again.'}
      </p>
    </li>
  );
}
