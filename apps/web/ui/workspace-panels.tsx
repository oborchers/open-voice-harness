import { Inbox, ListTodo } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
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
import { useConversationFolders } from './conversation-queries';
import { useMedia, usePreference, type Ports } from './hooks';
import type { Workspace } from './workspace';
import type { useInboxStatus } from './inbox-queries';

/** The areas beside the conversation. One is open at a time; Tasks is the default. */
export type Area = 'inbox' | 'files' | 'usage';

/**
 * A shown text takes the place beside the conversation. An area the user opens afterwards
 * lies in front of it, and the text is back once that area closes.
 */
function useCovered(artifact: string | undefined, makeRoom: () => void) {
  const [over, setOver] = useState<string>();
  const clear = useRef(makeRoom);
  clear.current = makeRoom;
  useEffect(() => {
    if (artifact) clear.current();
    else setOver(undefined);
  }, [artifact]);
  return {
    covered: artifact !== undefined && over === artifact,
    cover: () => setOver(artifact),
    uncover: () => setOver(undefined),
  };
}

/** A window too low for a desktop: a phone lying on its side. */
const lowQuery = '(max-height: 500px)';

/**
 * An HTML page or a player keeps the sheet it was in, because moved beside the conversation it
 * would start over. A phone lying on its side shows it in the sheet, where turning keeps it.
 */
function useSheet(ports: Ports, narrow: boolean, artifact: string | undefined, page: boolean) {
  const low = useMedia(ports, lowQuery);
  const [kept, setKept] = useState<string>();
  const sheet = narrow || (page && (low || kept === artifact));
  if (kept !== undefined && kept !== artifact) setKept(undefined);
  else if (page && sheet && kept !== artifact) setKept(artifact);
  return sheet;
}

/** Side bars stay as the user left them; on narrow screens they are drawers. */
export function usePanels(ports: Ports, artifact?: string, page = false) {
  const narrow = useMedia(ports, narrowQuery);
  const sheet = useSheet(ports, narrow, artifact, page);
  const [nav, setNav] = usePreference(ports, 'ovh.conversations', true);
  const [tasks, setTasks] = usePreference(ports, 'ovh.tasks', false);
  const [area, setArea] = useState<Area>();
  const [drawer, setDrawer] = useState<'nav' | 'tasks'>();
  // A text that appears takes the place of an area that was open before it. A phone page stays.
  const { covered, cover, uncover } = useCovered(artifact, () => !narrow && setArea(undefined));
  // Tasks open as a drawer over a text that covers the screen, also on a phone lying on its side.
  const layered = narrow || (sheet && artifact !== undefined);
  /** On a desktop a shown text stands in front of a Tasks panel that was open before it. */
  const textInFront = !sheet && artifact !== undefined && !covered && !area;
  const toggleArea = (next: Area) => {
    setDrawer(undefined);
    if (area === next) uncover();
    else cover();
    setArea(area === next ? undefined : next);
  };
  const showTasks = () => {
    setArea(undefined);
    cover();
    if (layered) setDrawer('tasks');
    else setTasks(true);
  };
  return {
    narrow,
    /** A shown text covers the conversation, not beside it. */
    sheet,
    /** Tasks are a drawer, not a panel beside the conversation. */
    layered,
    nav,
    tasks,
    drawer,
    area,
    textInFront,
    /** Brings a text back in front of whatever was opened over it. */
    showText: () => {
      uncover();
      setArea(undefined);
      setDrawer(undefined);
    },
    inbox: area === 'inbox',
    tasksOpen: !area && !textInFront && (layered ? drawer === 'tasks' : tasks),
    toggleInbox: () => toggleArea('inbox'),
    toggleFiles: () => toggleArea('files'),
    toggleUsage: () => toggleArea('usage'),
    closeArea: () => {
      uncover();
      setArea(undefined);
    },
    close: () => {
      uncover();
      setArea(undefined);
      setDrawer(undefined);
    },
    showNav: () => (narrow ? setDrawer('nav') : setNav(true)),
    hideNav: () => setNav(false),
    toggleTasks: () => {
      if (layered || area !== undefined || textInFront || !tasks) return showTasks();
      uncover();
      setTasks(false);
    },
    showTasks,
    hideTasks: () => {
      uncover();
      if (layered) setDrawer(undefined);
      else setTasks(false);
    },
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
            if (item.kind !== 'artifact') return ws.openInboxOrigin(item);
            panels.showText();
            void ws.artifact.reveal(item.id).then(() => ws.openInboxOrigin(item));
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
    <AreaFrame panels={panels} title="Texts and files" trigger={trigger} destination={destination}>
      {(close) => (
        <FilesArea
          ports={ports}
          conversation={ws.files.conversation}
          texts={ws.texts}
          shownText={ws.artifact.open?.id}
          openText={(id, byKey) => {
            // The keyboard returns to the area's opener. A pointer would only get its tooltip
            // over the text there.
            if (byKey) close();
            panels.showText();
            ws.artifact.show(id);
          }}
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

/** "New conversation", as the side bar and the header offer it. */
export const newConversation = (ws: Workspace, panels: Panels) => () => {
  ws.home();
  panels.close();
};

export function Navigation({
  ws,
  panels,
  signedIn,
  settings,
  settingsButton,
  ports,
  canvas,
}: NavigationProps) {
  const download = useConversationDownload(ws.download);
  const search = useConversationSearch(ports);
  const enabled = !ws.signInRequired;
  const catalog = useConversationFolders(
    ports.api,
    enabled && (panels.narrow ? panels.drawer === 'nav' : panels.nav),
  );
  const then = (action: () => void) => () => {
    action();
    panels.close();
  };
  const list = (
    <ConversationList
      items={ws.conversations.items ?? []}
      folder={ws.folder}
      api={ports.api}
      catalog={catalog}
      enabled={enabled}
      search={search}
      openResult={(hit) => then(() => ws.openResult(hit))()}
      current={ws.viewed}
      more={ws.conversations.more}
      failed={ws.conversations.failed}
      signedIn={signedIn}
      settings={settings}
      settingsButton={settingsButton}
      open={(id) => then(() => ws.open(id))()}
      home={newConversation(ws, panels)}
      canvas={canvas && then(canvas)}
      loadMore={ws.conversations.loadMore}
      retry={ws.conversations.retry}
      later={ports.env.later}
      download={download}
      copyLink={ws.copyLink}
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
  canvas?: (() => void) | undefined;
}
