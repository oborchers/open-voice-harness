import { useRef, useState, type Ref } from 'react';
import { DropdownMenu } from 'radix-ui';
import {
  Download,
  Ellipsis,
  PanelLeftClose,
  Pencil,
  Plus,
  Settings,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';
import type { Conversation, ConversationSearchHit } from '@ovh/core/contracts';
import {
  ConversationSearchField,
  ConversationSearchResults,
  type ConversationSearch,
} from './conversation-search';
import { IconButton } from './button';
import { cn } from './cn';
import { Brand } from './logo';
import { displayTitle } from './title';
import { RenameDialog } from './rename-dialog';

export interface ConversationListProps {
  items: Conversation[];
  folder: string | undefined;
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
};

function ConversationMenu({ conversation, download, remove, rename }: RowAction) {
  const status = download.statuses[conversation.id] ?? 'idle';
  const trigger = useRef<HTMLButtonElement>(null);
  const openingRename = useRef(false);
  const [renaming, setRenaming] = useState(false);
  return (
    <>
      <DropdownMenu.Root>
        <DropdownMenu.Trigger
          ref={trigger}
          aria-label={`Options for ${displayTitle(conversation.title, conversation.titleSource)}`}
          className="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted hover:text-ink pointer-coarse:size-11 md:pointer-fine:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100 md:data-[state=open]:opacity-100"
        >
          <Ellipsis className="size-4" />
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="end"
            onCloseAutoFocus={(event) => {
              if (openingRename.current) event.preventDefault();
              openingRename.current = false;
            }}
            className="z-50 min-w-40 rounded-xl border border-line bg-raise p-1 shadow-lg"
          >
            <DropdownMenu.Item
              className={cn(
                entry,
                'pointer-coarse:min-h-11 data-disabled:cursor-default data-disabled:text-muted',
              )}
              disabled={status === 'busy'}
              onSelect={() => void download.start(conversation.id)}
            >
              <Download aria-hidden="true" className="size-4 shrink-0" /> Download Markdown
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={cn(entry, 'pointer-coarse:min-h-11')}
              onSelect={() => {
                openingRename.current = true;
                setRenaming(true);
              }}
            >
              <Pencil aria-hidden="true" className="size-4 shrink-0" /> Rename
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={cn(entry, 'text-bad pointer-coarse:min-h-11')}
              onSelect={() => remove(conversation)}
            >
              <Trash2 className="size-4" /> Delete
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {renaming && (
        <RenameDialog
          initial={displayTitle(conversation.title, conversation.titleSource)}
          save={(title) => rename(conversation.id, title)}
          close={() => setRenaming(false)}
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
  download,
  remove,
  rename,
}: Pick<ConversationListProps, 'open'> &
  RowAction & {
    current: boolean;
  }) {
  const status = download.statuses[conversation.id] ?? 'idle';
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
        <ConversationMenu {...{ conversation, download, remove, rename }} />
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
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {props.search.active ? (
          <ConversationSearchResults
            search={props.search}
            folder={props.folder}
            open={props.openResult}
          />
        ) : (
          <RecentConversations {...props} />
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

function RecentConversations(props: ConversationListProps) {
  return (
    <>
      <h2 className="px-3 pt-4 pb-1 text-xs font-semibold text-muted">Recent</h2>
      {props.failed && (
        <p className="px-3 py-2 text-sm text-muted">Conversations could not be loaded.</p>
      )}
      <ul>
        {props.items.map((conversation) => (
          <Item
            key={conversation.id}
            conversation={conversation}
            current={conversation.id === props.current}
            open={props.open}
            download={props.download}
            remove={props.remove}
            rename={props.rename}
          />
        ))}
      </ul>
      {props.more && (
        <button type="button" className={cn(row, 'text-muted')} onClick={props.loadMore}>
          Show older
        </button>
      )}
    </>
  );
}
