import { Inbox, ListTodo } from 'lucide-react';
import { useRef, useState } from 'react';
import type { ReactNode, Ref, RefObject } from 'react';
import { narrowQuery } from '../platform/browser';
import { Drawer } from './drawer';
import { InboxPanel } from './inbox-panel';
import { FilesArea } from './conversation-files';
import { UsageArea } from './conversation-usage';
import { focusTranscriptItem } from './message';
import type { ConversationFile } from '../state/conversation-files';
import { ConversationList } from './conversation-list';
import { useConversationDownload } from './conversation-row';
import { useConversationSearch } from './conversation-search';
import { useConversationFolders } from './conversation-folders';
import { useMedia, usePreference, type Ports } from './hooks';
import type { Workspace } from './workspace';
import type { useInboxStatus } from './use-inbox-status';

/** The areas beside the conversation. One is open at a time; Tasks is the default. */
export type Area = 'inbox' | 'files' | 'usage';

/** Side bars stay as the user left them; on narrow screens they are drawers. */
export function usePanels(ports: Ports) {
  const narrow = useMedia(ports, narrowQuery);
  const [nav, setNav] = usePreference(ports, 'ovh.conversations', true);
  const [tasks, setTasks] = usePreference(ports, 'ovh.tasks', false);
  const [area, setArea] = useState<Area>();
  const [drawer, setDrawer] = useState<'nav' | 'tasks'>();
  const toggleArea = (next: Area) => {
    setDrawer(undefined);
    setArea(area === next ? undefined : next);
  };
  return {
    narrow,
    nav,
    tasks,
    drawer,
    area,
    inbox: area === 'inbox',
    tasksOpen: !area && (narrow ? drawer === 'tasks' : tasks),
    toggleInbox: () => toggleArea('inbox'),
    toggleFiles: () => toggleArea('files'),
    toggleUsage: () => toggleArea('usage'),
    closeArea: () => setArea(undefined),
    close: () => {
      setArea(undefined);
      setDrawer(undefined);
    },
    showNav: () => (narrow ? setDrawer('nav') : setNav(true)),
    hideNav: () => setNav(false),
    toggleTasks: () => {
      setArea(undefined);
      if (narrow) setDrawer('tasks');
      else setTasks(area !== undefined || !tasks);
    },
    showTasks: () => {
      setArea(undefined);
      if (narrow) setDrawer('tasks');
      else setTasks(true);
    },
    hideTasks: () => (narrow ? setDrawer(undefined) : setTasks(false)),
  };
}
export type Panels = ReturnType<typeof usePanels>;

/** Actions that sit under the attachments in the plus menu. */
export function rareActions(panels: Panels, inboxEnabled: boolean) {
  return [
    { label: 'Show tasks', icon: ListTodo, run: panels.showTasks },
    ...(inboxEnabled ? [{ label: 'Open inbox', icon: Inbox, run: panels.toggleInbox }] : []),
  ];
}

/** A side area: a full page with Back on a phone, a panel beside the conversation on a desktop. */
function AreaFrame({
  panels,
  title,
  trigger,
  destination,
  children,
}: {
  panels: Panels;
  title: string;
  trigger: RefObject<HTMLButtonElement | null> | undefined;
  /** A message to focus once the page has closed, instead of the opener. */
  destination?: RefObject<HTMLElement | null>;
  children: (close: () => void) => ReactNode;
}) {
  const restoreFocus = () => {
    const target = destination?.current;
    if (destination) destination.current = null;
    if (target?.isConnected) focusTranscriptItem(target);
    else trigger?.current?.focus();
  };
  const close = () => {
    panels.closeArea();
    if (!panels.narrow) restoreFocus();
  };
  return panels.narrow ? (
    <Drawer open close={close} side="right" title={title} restoreFocus={restoreFocus} full>
      {children(close)}
    </Drawer>
  ) : (
    <div className="flex w-88 shrink-0 border-l border-line">{children(close)}</div>
  );
}

export function InboxActivity({
  panels,
  ports,
  ws,
  trigger,
  callConversation,
  inboxStatus,
}: {
  panels: Panels;
  ports: Ports;
  ws: Workspace;
  trigger: RefObject<HTMLButtonElement | null>;
  callConversation: string | undefined;
  inboxStatus: ReturnType<typeof useInboxStatus>;
}) {
  return (
    <AreaFrame panels={panels} title="Inbox" trigger={trigger}>
      {(close) => (
        <InboxPanel
          access={ports.api.inbox}
          status={inboxStatus}
          desktop={!panels.narrow}
          callConversation={callConversation}
          close={close}
          openOrigin={(item) => {
            close();
            ws.openInboxOrigin(item);
          }}
        />
      )}
    </AreaFrame>
  );
}

export function FilesActivity({
  panels,
  ports,
  ws,
  files,
  trigger,
}: {
  panels: Panels;
  ports: Ports;
  ws: Workspace;
  files: ConversationFile[];
  trigger: RefObject<HTMLButtonElement | null> | undefined;
}) {
  const destination = useRef<HTMLElement | null>(null);
  return (
    <AreaFrame panels={panels} title="Files" trigger={trigger} destination={destination}>
      {(close) => (
        <FilesArea
          ports={ports}
          conversation={ws.files.conversation}
          files={files}
          checked={ws.files.checked}
          stale={ws.files.stale}
          refresh={ws.files.refresh}
          narrow={panels.narrow}
          close={close}
          open={(sequence) => {
            if (panels.narrow) panels.closeArea();
            ws.openMessage(sequence);
          }}
          visit={(target) => {
            // On a phone the page closes first; the message takes focus when it is gone.
            if (panels.narrow) {
              destination.current = target;
              panels.closeArea();
            } else focusTranscriptItem(target);
          }}
        />
      )}
    </AreaFrame>
  );
}

export function UsageActivity({
  panels,
  ports,
  ws,
  id,
  trigger,
}: {
  panels: Panels;
  ports: Ports;
  ws: Workspace;
  id: string;
  trigger: RefObject<HTMLButtonElement | null> | undefined;
}) {
  return (
    <AreaFrame panels={panels} title="Call cost" trigger={trigger}>
      {(close) => (
        <UsageArea
          key={`usage:${id}`}
          ports={ports}
          id={id}
          calling={ws.calling && id === ws.live}
          revision={ws.callStatusRevision}
          narrow={panels.narrow}
          close={close}
        />
      )}
    </AreaFrame>
  );
}

export function Navigation({
  ws,
  panels,
  signedIn,
  settings,
  settingsButton,
  ports,
}: NavigationProps) {
  const page = ws.conversations.page;
  const download = useConversationDownload(ws.download);
  const search = useConversationSearch(ports);
  const catalog = useConversationFolders(
    ports.api,
    panels.narrow ? panels.drawer === 'nav' : panels.nav,
  );
  const then = (action: () => void) => () => {
    action();
    panels.close();
  };
  const list = (
    <ConversationList
      items={page?.conversations ?? []}
      folder={ws.folder}
      api={ports.api}
      catalog={catalog}
      revision={ws.conversations.revision}
      updateFolder={ws.conversations.updateFolder}
      reload={ws.conversations.reload}
      titleOf={ws.titleOf}
      search={search}
      openResult={(hit) => then(() => ws.openResult(hit))()}
      current={ws.viewed}
      more={page?.nextCursor !== undefined}
      failed={ws.conversations.failed}
      signedIn={signedIn}
      settings={settings}
      settingsButton={settingsButton}
      open={(id) => then(() => ws.open(id))()}
      home={then(ws.home)}
      loadMore={ws.conversations.loadMore}
      download={download}
      copyLink={ws.copyLink}
      rename={ws.rename}
      remove={(conversation) => then(() => ws.askDelete(conversation))()}
      {...(panels.narrow ? { close: panels.close } : { collapse: panels.hideNav })}
    />
  );
  if (panels.narrow)
    return (
      <Drawer open={panels.drawer === 'nav'} close={panels.close} side="left" title="Conversations">
        {list}
      </Drawer>
    );
  return panels.nav ? <div className="flex w-66 shrink-0 flex-col bg-side">{list}</div> : null;
}
interface NavigationProps {
  ports: Ports;
  ws: Workspace;
  panels: Panels;
  signedIn: boolean;
  settings: () => void;
  settingsButton: Ref<HTMLButtonElement>;
}
