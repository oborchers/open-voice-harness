import { useEffect, useRef, useState, type Ref } from 'react';
import { DropdownMenu } from 'radix-ui';
import { Archive, ArrowLeft, PanelLeftClose, Plus, Settings, UserRound, X } from 'lucide-react';
import type {
  Conversation,
  ConversationFolder,
  ConversationOrganization,
  ConversationSearchHit,
} from '@ovh/core/contracts';
import {
  ConversationSearchField,
  ConversationSearchResults,
  type ConversationSearch,
} from './conversation-search';
import { IconButton } from './button';
import { cn } from './cn';
import { Brand } from './logo';
import { FolderIndex, type FolderCatalog } from './conversation-folders';
import { useConversations, type Ports } from './hooks';
import { ConversationRow, type ConversationRowActions } from './conversation-row';

export interface ConversationListProps {
  items: Conversation[];
  folder: string | undefined;
  api: Ports['api'];
  catalog: FolderCatalog;
  revision: string;
  updateFolder: (conversation: Conversation) => void;
  reload: () => void;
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
  download: ConversationRowActions['download'];
  copyLink: ConversationRowActions['copyLink'];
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
const organizationSaved = {
  pin: 'Conversation pinned.',
  unpin: 'Conversation unpinned.',
  archive: 'Conversation moved to Archive.',
  restore: 'Conversation restored.',
};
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
    <div className="shrink-0 border-t border-line p-2">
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

function ListHeader({ props }: { props: ConversationListProps }) {
  return (
    <>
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
    </>
  );
}

function useListActions(props: ConversationListProps) {
  const [changes, setChanges] = useState(0);
  const [organizing, setOrganizing] = useState(false);
  const [notice, setNotice] = useState<{ text: string; failed?: true }>();
  const move = async (id: string, destination: number | null) => {
    const updated = await props.api.moveConversation(id, destination);
    props.updateFolder(updated);
    setChanges((count) => count + 1);
  };
  const organize = async (id: string, input: ConversationOrganization) => {
    const action =
      input.archived === undefined
        ? input.pinned
          ? 'pin'
          : 'unpin'
        : input.archived
          ? 'archive'
          : 'restore';
    setOrganizing(true);
    setNotice({ text: 'Saving conversation changes…' });
    try {
      await props.api.organizeConversation(id, input);
      props.reload();
      setChanges((count) => count + 1);
      setNotice({ text: organizationSaved[action] });
      return true;
    } catch {
      setNotice({
        text: `Could not ${action} this conversation. Open its options to try again.`,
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
    rename: props.rename,
    folders: props.catalog.folders,
    organizing,
    organize,
    move,
  };
  return { actions, changes, notice };
}

function OrganizationNotice({ notice }: { notice: ReturnType<typeof useListActions>['notice'] }) {
  return (
    <>
      <p
        role="status"
        className={notice && !notice.failed ? 'px-3 py-2 text-sm text-muted' : 'sr-only'}
      >
        {notice?.failed ? '' : notice?.text}
      </p>
      {notice?.failed && (
        <p role="alert" className="px-3 py-2 text-sm text-bad">
          {notice.text}
        </p>
      )}
    </>
  );
}

export function ConversationList(props: ConversationListProps) {
  const [folderId, setFolderId] = useState<number>();
  const [archived, setArchived] = useState(false);
  const { actions, changes, notice } = useListActions(props);
  const archiveButton = useRef<HTMLButtonElement>(null);
  const returningFromArchive = useRef(false);
  const lastOpened = useRef<number>(undefined);
  const currentFolder = props.catalog.folders?.find(({ id }) => id === folderId);
  useEffect(() => {
    if (!archived && returningFromArchive.current) {
      archiveButton.current?.focus();
      returningFromArchive.current = false;
    }
  }, [archived]);
  const back = () => {
    if (archived) {
      returningFromArchive.current = true;
      setArchived(false);
    } else {
      lastOpened.current = currentFolder?.id;
      setFolderId(undefined);
    }
  };
  return (
    <nav aria-label="Conversations" className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <ListHeader props={props} />
        <div className="px-2 pt-1 pb-2">
          <OrganizationNotice notice={notice} />
          {props.search.active ? (
            <ConversationSearchResults
              search={props.search}
              folder={props.folder}
              open={props.openResult}
            />
          ) : archived || currentFolder ? (
            <CollectionContents
              key={currentFolder?.id ?? 'archive'}
              props={props}
              folder={currentFolder}
              actions={actions}
              revision={`${props.revision}:${changes}`}
              back={back}
            />
          ) : (
            <>
              <FolderIndex catalog={props.catalog} open={setFolderId} lastOpened={lastOpened} />
              <h2 className="px-3 pt-4 pb-1 text-xs font-semibold text-muted">Recent</h2>
              <ConversationItems
                props={props}
                actions={{ ...actions, restoreFocus: () => archiveButton.current?.focus() }}
                page={props}
              />
            </>
          )}
        </div>
      </div>
      <div className="shrink-0 border-t border-line p-2">
        <button
          ref={archiveButton}
          type="button"
          className={cn(row, 'pointer-coarse:min-h-11')}
          aria-current={archived && !props.search.active ? 'page' : undefined}
          onClick={() => {
            props.search.change('');
            setFolderId(undefined);
            setArchived(true);
          }}
        >
          <Archive aria-hidden="true" className="size-4 text-muted" /> Archive
        </button>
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

function CollectionContents({
  props,
  folder,
  actions,
  revision,
  back,
}: {
  props: ConversationListProps;
  folder: ConversationFolder | undefined;
  actions: ConversationRowActions;
  revision: string;
  back: () => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [retry, setRetry] = useState(0);
  const listing = useConversations({ api: props.api }, `${revision}:${retry}`, folder?.id, !folder);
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
    <section aria-label={folder ? `Folder ${folder.name}` : 'Archived conversations'}>
      <button
        ref={trigger}
        type="button"
        className={cn(row, 'text-muted pointer-coarse:min-h-11')}
        onClick={back}
      >
        <ArrowLeft aria-hidden="true" className="size-4" /> All conversations
      </button>
      <h2 className="px-3 pt-4 pb-1 text-sm font-semibold [overflow-wrap:anywhere]">
        {folder?.name ?? 'Archive'}
      </h2>
      {!listing.page && !listing.failed && (
        <p role="status" className="px-3 py-2 text-xs text-muted">
          Loading conversations…
        </p>
      )}
      {listing.page && !page.items.length && (
        <p className="px-3 py-2 text-sm text-muted">
          {folder ? 'This folder is empty.' : 'No archived conversations.'}
        </p>
      )}
      <ConversationItems
        props={props}
        actions={{
          ...actions,
          restoreFocus: () => trigger.current?.focus(),
          ...(folder ? { restoreAfterMove: () => trigger.current?.focus() } : {}),
        }}
        page={page}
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
  actions,
  page,
}: {
  props: ConversationListProps;
  actions: ConversationRowActions;
  page: ListPage;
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
          <ConversationRow
            key={conversation.id}
            conversation={conversation}
            current={conversation.id === props.current}
            open={props.open}
            {...actions}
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
