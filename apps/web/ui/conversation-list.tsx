import { useEffect, useRef, useState, type Ref } from 'react';
import { DropdownMenu } from 'radix-ui';
import {
  ArrowLeft,
  Download,
  FolderInput,
  PanelLeftClose,
  Pencil,
  Plus,
  Settings,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';
import type { Conversation, ConversationFolder, ConversationSearchHit } from '@ovh/core/contracts';
import {
  ConversationSearchField,
  ConversationSearchResults,
  type ConversationSearch,
} from './conversation-search';
import { IconButton } from './button';
import { cn } from './cn';
import { Brand } from './logo';
import { displayTitle } from './title';
import { ConversationOptions, optionItem } from './conversation-options';
import { RenameDialog } from './rename-dialog';
import { FolderIndex, type FolderCatalog } from './conversation-folders';
import { MoveConversationDialog } from './conversation-folder-dialog';
import { useConversations, type Ports } from './hooks';

export interface ConversationListProps {
  items: Conversation[];
  folder: string | undefined;
  api: Ports['api'];
  catalog: FolderCatalog;
  revision: string;
  updateFolder: (conversation: Conversation) => void;
  titleOf: (id: string) => Conversation | undefined;
  search: ConversationSearch;
  openResult: (hit: ConversationSearchHit) => void;
  current: string | undefined;
  more: boolean;
  failed: boolean;
  signedIn: boolean;
  settings?: () => void;
  settingsButton?: Ref<HTMLButtonElement>;
  open: (id: string) => void;
  home: () => void;
  loadMore: () => void;
  download: ReturnType<typeof useConversationDownload>;
  remove: (conversation: Conversation) => void;
  rename: (id: string, title: string) => Promise<void>;
  collapse?: () => void;
  /** Set instead of `collapse` when the list is a drawer. */
  close?: () => void;
}
const row =
  'flex min-h-10 w-full cursor-pointer items-center gap-3 rounded-lg px-3 text-left text-sm text-ink hover:bg-soft';
const entry =
  'flex min-h-10 cursor-pointer items-center gap-3 rounded-lg px-3 text-sm outline-none data-highlighted:bg-soft';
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

type RowAction = Pick<ConversationListProps, 'download' | 'remove' | 'rename'> & {
  conversation: Conversation;
  folders: ConversationFolder[] | undefined;
  move: (id: string, folderId: number | null) => Promise<void>;
  restoreAfterMove?: () => void;
};

function ConversationMenu({
  conversation,
  download,
  remove,
  rename,
  folders,
  move,
  restoreAfterMove,
}: RowAction) {
  const downloading = download.statuses[conversation.id] === 'busy';
  const trigger = useRef<HTMLButtonElement>(null);
  const openingDialog = useRef(false);
  const moved = useRef(false);
  const [editing, setEditing] = useState<'move' | 'rename'>();
  const edit = (action: 'move' | 'rename') => {
    openingDialog.current = true;
    moved.current = false;
    setEditing(action);
  };
  return (
    <>
      <ConversationOptions
        label={`Options for ${displayTitle(conversation.title, conversation.titleSource)}`}
        trigger={trigger}
        openingDialog={openingDialog}
        quiet
      >
        <DropdownMenu.Item
          className={cn(optionItem, 'data-disabled:cursor-default data-disabled:text-muted')}
          disabled={downloading}
          onSelect={() => void download.start(conversation.id)}
        >
          <Download aria-hidden="true" className="size-4 shrink-0" /> Download Markdown
        </DropdownMenu.Item>
        <DropdownMenu.Item className={optionItem} onSelect={() => edit('rename')}>
          <Pencil aria-hidden="true" className="size-4 shrink-0" /> Rename
        </DropdownMenu.Item>
        {(!!folders?.length || conversation.conversationFolder) && (
          <DropdownMenu.Item className={optionItem} onSelect={() => edit('move')}>
            <FolderInput aria-hidden="true" className="size-4 shrink-0" /> Move to folder
          </DropdownMenu.Item>
        )}
        <DropdownMenu.Item
          className={cn(optionItem, 'text-bad')}
          onSelect={() => remove(conversation)}
        >
          <Trash2 className="size-4" /> Delete
        </DropdownMenu.Item>
      </ConversationOptions>
      {editing === 'move' && (
        <MoveConversationDialog
          action={{
            close: () => setEditing(undefined),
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
      )}
      {editing === 'rename' && (
        <RenameDialog
          initial={displayTitle(conversation.title, conversation.titleSource)}
          save={(title) => rename(conversation.id, title)}
          close={() => setEditing(undefined)}
          trigger={trigger}
        />
      )}
    </>
  );
}

function Item({
  conversation,
  current,
  open,
  ...actions
}: Pick<ConversationListProps, 'open'> &
  RowAction & {
    current: boolean;
  }) {
  const status = actions.download.statuses[conversation.id] ?? 'idle';
  return (
    <li>
      <div className={cn('group flex items-center rounded-lg hover:bg-soft', current && 'bg-soft')}>
        <button
          type="button"
          aria-current={current ? 'page' : undefined}
          className="min-h-10 min-w-0 flex-1 cursor-pointer truncate px-3 text-left text-sm pointer-coarse:min-h-11"
          onClick={() => open(conversation.id)}
        >
          {displayTitle(conversation.title, conversation.titleSource)}
        </button>
        <ConversationMenu conversation={conversation} {...actions} />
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
    </li>
  );
}

/** One place for settings; further entries join this menu. */
function Footer({
  signedIn,
  settings,
  buttonRef,
}: {
  signedIn: boolean;
  settings: (() => void) | undefined;
  buttonRef: Ref<HTMLButtonElement> | undefined;
}) {
  return (
    <div className="border-t border-line p-2">
      <DropdownMenu.Root>
        <DropdownMenu.Trigger ref={buttonRef} className={row}>
          <Settings className="size-4 text-muted" /> Settings
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            side="top"
            align="start"
            className="z-50 min-w-56 rounded-xl border border-line bg-raise p-1 shadow-lg"
          >
            <DropdownMenu.Item className={entry} onSelect={settings}>
              <Settings className="size-4 text-muted" /> Voice and preferences
            </DropdownMenu.Item>
            {signedIn && (
              <DropdownMenu.Item asChild>
                <a className={entry} href="/auth/session">
                  <UserRound className="size-4 text-muted" /> Manage sign-in
                </a>
              </DropdownMenu.Item>
            )}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );
}

export function ConversationList(props: ConversationListProps) {
  const [folderId, setFolderId] = useState<number>();
  const [moves, setMoves] = useState(0);
  const lastOpened = useRef<number>(undefined);
  const currentFolder = props.catalog.folders?.find(({ id }) => id === folderId);
  const move = async (id: string, destination: number | null) => {
    const updated = await props.api.moveConversation(id, destination);
    props.updateFolder(updated);
    setMoves((count) => count + 1);
  };
  return (
    <nav aria-label="Conversations" className="flex min-h-0 flex-1 flex-col">
      <div className="grid h-14 grid-cols-[1fr_auto_1fr] items-center px-2">
        <Brand className="col-start-2" />
        {props.collapse && (
          <IconButton
            className="justify-self-end"
            label="Hide conversations"
            onClick={props.collapse}
          >
            <PanelLeftClose className="size-4" />
          </IconButton>
        )}
        {props.close && (
          <IconButton
            className="justify-self-end"
            label="Close conversations"
            onClick={props.close}
          >
            <X className="size-4" />
          </IconButton>
        )}
      </div>
      <div className="px-2">
        <button type="button" className={row} onClick={props.home}>
          <Plus className="size-4" /> New conversation
        </button>
        <ConversationSearchField search={props.search} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pt-1 pb-2">
        {props.search.active ? (
          <ConversationSearchResults
            search={props.search}
            folder={props.folder}
            open={props.openResult}
          />
        ) : currentFolder ? (
          <FolderContents
            key={currentFolder.id}
            props={props}
            folder={currentFolder}
            move={move}
            revision={`${props.revision}:${moves}`}
            back={() => {
              lastOpened.current = currentFolder.id;
              setFolderId(undefined);
            }}
          />
        ) : (
          <>
            <FolderIndex catalog={props.catalog} open={setFolderId} lastOpened={lastOpened} />
            <h2 className="px-3 pt-4 pb-1 text-xs font-semibold text-muted">Recent</h2>
            <ConversationItems props={props} move={move} page={props} />
          </>
        )}
      </div>
      <Footer
        signedIn={props.signedIn}
        settings={props.settings}
        buttonRef={props.settingsButton}
      />
    </nav>
  );
}

interface ListPage {
  items: Conversation[];
  failed: boolean;
  more: boolean;
  loadMore: () => void;
}

type Move = RowAction['move'];

function FolderContents({
  props,
  folder,
  move,
  revision,
  back,
}: {
  props: ConversationListProps;
  folder: ConversationFolder;
  move: Move;
  revision: string;
  back: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [retry, setRetry] = useState(0);
  const listing = useConversations({ api: props.api }, `${revision}:${retry}`, folder.id);
  useEffect(() => trigger.current?.focus(), []);
  const page = {
    items:
      listing.page?.conversations.map((conversation) => {
        const title = props.titleOf(conversation.id);
        return title
          ? { ...conversation, title: title.title, titleSource: title.titleSource! }
          : conversation;
      }) ?? [],
    more: listing.page?.nextCursor !== undefined,
    failed: listing.failed,
    loadMore: listing.loadMore,
  };
  return (
    <section aria-label={`Folder ${folder.name}`}>
      <button
        ref={trigger}
        type="button"
        className={cn(row, 'text-muted pointer-coarse:min-h-11')}
        onClick={back}
      >
        <ArrowLeft aria-hidden="true" className="size-4" /> All conversations
      </button>
      <h2 className="px-3 pt-4 pb-1 text-sm font-semibold [overflow-wrap:anywhere]">
        {folder.name}
      </h2>
      {!listing.page && !listing.failed && (
        <p role="status" className="px-3 py-2 text-xs text-muted">
          Loading conversations…
        </p>
      )}
      {listing.page && !page.items.length && (
        <p className="px-3 py-2 text-sm text-muted">This folder is empty.</p>
      )}
      <ConversationItems
        props={props}
        move={move}
        page={page}
        restoreAfterMove={() => trigger.current?.focus()}
      />
      {listing.failed && (
        <button type="button" className={row} onClick={() => setRetry((count) => count + 1)}>
          Try again
        </button>
      )}
    </section>
  );
}

function ConversationItems({
  props,
  move,
  page,
  restoreAfterMove,
}: {
  props: ConversationListProps;
  move: Move;
  page: ListPage;
  restoreAfterMove?: () => void;
}) {
  return (
    <>
      {page.failed && (
        <p role="alert" className="px-3 py-2 text-sm text-bad">
          Conversations could not be loaded.
        </p>
      )}
      <ul>
        {page.items.map((conversation) => (
          <Item
            key={conversation.id}
            conversation={conversation}
            current={conversation.id === props.current}
            open={props.open}
            download={props.download}
            remove={props.remove}
            rename={props.rename}
            folders={props.catalog.folders}
            move={move}
            {...(restoreAfterMove ? { restoreAfterMove } : {})}
          />
        ))}
      </ul>
      {page.more && (
        <button
          type="button"
          className={cn(row, 'text-muted pointer-coarse:min-h-11')}
          onClick={page.loadMore}
        >
          Show older
        </button>
      )}
    </>
  );
}
