import { Inbox, ListTodo } from 'lucide-react';
import { useState } from 'react';
import type { Ref, RefObject } from 'react';
import { narrowQuery } from '../platform/browser';
import { Drawer } from './drawer';
import { InboxPanel } from './inbox-panel';
import { ConversationList } from './conversation-list';
import { useConversationDownload } from './conversation-row';
import { useConversationSearch } from './conversation-search';
import { useConversationFolders } from './conversation-folders';
import { useMedia, usePreference, type Ports } from './hooks';
import type { Workspace } from './workspace';
import type { useInboxStatus } from './use-inbox-status';

/** Side bars stay as the user left them; on narrow screens they are drawers. */
export function usePanels(ports: Ports) {
  const narrow = useMedia(ports, narrowQuery);
  const [nav, setNav] = usePreference(ports, 'ovh.conversations', true);
  const [tasks, setTasks] = usePreference(ports, 'ovh.tasks', false);
  const [inbox, setInbox] = useState(false);
  const [drawer, setDrawer] = useState<'nav' | 'tasks'>();
  return {
    narrow,
    nav,
    tasks,
    drawer,
    inbox,
    tasksOpen: !inbox && (narrow ? drawer === 'tasks' : tasks),
    toggleInbox: () => {
      setDrawer(undefined);
      setInbox(!inbox);
    },
    closeInbox: () => setInbox(false),
    close: () => {
      setInbox(false);
      setDrawer(undefined);
    },
    showNav: () => (narrow ? setDrawer('nav') : setNav(true)),
    hideNav: () => setNav(false),
    toggleTasks: () => {
      setInbox(false);
      if (narrow) setDrawer('tasks');
      else setTasks(inbox || !tasks);
    },
    showTasks: () => {
      setInbox(false);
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
  const restoreFocus = () => trigger.current?.focus();
  const close = () => {
    panels.closeInbox();
    if (!panels.narrow) restoreFocus();
  };
  const panel = (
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
  );
  return panels.narrow ? (
    <Drawer open close={close} side="right" title="Inbox" restoreFocus={restoreFocus}>
      {panel}
    </Drawer>
  ) : (
    <div className="flex w-88 shrink-0 border-l border-line">{panel}</div>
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
