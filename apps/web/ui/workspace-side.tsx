import { ArtifactView } from './artifact-view';
import { Drawer } from './drawer';
import { Header, type HeaderProps } from './header';
import { useRef } from 'react';
import type { MouseEvent, ReactNode, RefObject } from 'react';
import type { Answer } from './approval-card';
import type { HomeAuth } from './home';
import type { Ports } from './hooks';
import { focusTranscriptItem } from './message';
import { TasksPanel } from './tasks-panel';
import { useRemoteTasks } from './remote-task-queries';
import { useInboxStatus } from './inbox-queries';
import { useConversationFileList } from './conversation-files';
import type { Workspace } from './workspace';
import {
  FilesActivity,
  InboxActivity,
  newConversation,
  UsageActivity,
  type Panels,
} from './workspace-panels';

function Activity({ api, ws, panels, answer, every, trigger }: ActivityProps) {
  const shown = panels.layered ? panels.drawer === 'tasks' : panels.tasks;
  const remote = useRemoteTasks(api, shown ? ws.viewed : undefined, ws.recorded);
  const heading = useRef<HTMLHeadingElement>(null);
  const destination = useRef<HTMLElement | null>(null);
  const restoreFocus = () => {
    const target = destination.current;
    destination.current = null;
    if (target?.isConnected) focusTranscriptItem(target);
    else trigger.current?.focus();
  };
  const visit = (event: MouseEvent<HTMLAnchorElement>) => {
    const link = event.currentTarget;
    const target = link.ownerDocument.getElementById(link.hash.slice(1));
    if (!target) return;
    event.preventDefault();
    if (panels.layered) {
      destination.current = target;
      panels.close();
    } else focusTranscriptItem(target);
  };
  const other = ws.activityElsewhere;
  const panel = (
    <TasksPanel
      every={every}
      board={ws.board}
      answer={answer}
      title={ws.title}
      loading={ws.loading}
      historyFailed={ws.historyFailed}
      recorded={ws.recorded}
      remote={remote}
      heading={heading}
      visit={visit}
      narrow={panels.layered}
      close={() => {
        panels.hideTasks();
        if (!panels.layered) restoreFocus();
      }}
      other={
        other && {
          ...other,
          open: () => {
            ws.open(other.id);
            heading.current?.focus();
          },
        }
      }
    />
  );
  if (panels.layered)
    return (
      <Drawer
        open={panels.drawer === 'tasks'}
        close={panels.close}
        side="right"
        title="Tasks"
        restoreFocus={restoreFocus}
        full
      >
        {panel}
      </Drawer>
    );
  return panels.tasks ? (
    <div className="flex w-88 shrink-0 flex-col border-l border-line">{panel}</div>
  ) : null;
}

interface ActivityProps {
  api: Ports['api'];
  every: Ports['env']['every'];
  ws: Workspace;
  panels: Panels;
  answer: Answer | undefined;
  trigger: RefObject<HTMLButtonElement | null>;
}

function viewedCallContext({ calling, viewed, live, state }: Workspace) {
  if (calling && ((viewed && viewed === live) || state.phase === 'starting'))
    return state.context ?? null;
}

interface HeaderAreas {
  inbox: HeaderProps['inbox'];
  files: HeaderProps['files'];
  usage: HeaderProps['usage'];
}

export function WorkspaceHeader({
  ws,
  panels,
  settings,
  tasksButton,
  areas,
  moreButton,
  clock,
  fullscreen,
}: {
  moreButton: RefObject<HTMLButtonElement | null>;
  ws: Workspace;
  panels: Panels;
  settings: { conversationsButton: RefObject<HTMLButtonElement | null> };
  tasksButton: RefObject<HTMLButtonElement | null>;
  areas: HeaderAreas;
  clock: ReactNode;
  fullscreen: HeaderProps['fullscreen'];
}) {
  const { board } = ws;
  const running =
    board.tasks.filter((task) => task.tone === 'running').length + board.voiceTools.length;
  return (
    <Header
      conversationsButton={settings.conversationsButton}
      {...areas}
      tasks={{
        button: tasksButton,
        open: panels.tasksOpen,
        toggle: panels.toggleTasks,
        waiting: board.waiting > 0,
        meta: board.waiting
          ? `${board.waiting} waiting for you`
          : running
            ? `${running} running`
            : undefined,
      }}
      narrow={panels.narrow}
      moreButton={moreButton}
      clock={clock}
      fullscreen={fullscreen}
      board={board}
      otherActivity={ws.activityElsewhere}
      context={viewedCallContext(ws)}
      autoApprove={ws.autoApprove}
      quiet={panels.tasksOpen || ws.board.waiting > 0}
      showConversations={panels.narrow || !panels.nav ? panels.showNav : undefined}
      newConversation={ws.viewed && !ws.unavailable ? newConversation(ws, panels) : undefined}
      toggleTasks={panels.toggleTasks}
    />
  );
}

/** The entry counts texts and files together. */
function fileSummary(files: number, { viewed, texts, files: read, edges }: Workspace) {
  const count = files + (texts.list?.filter((text) => !text.file).length ?? 0);
  // A window can hide files above it. Only the whole transcript, or a window with no more, is complete.
  const complete =
    (read.whole !== undefined || (!edges.older && !edges.newer)) &&
    (!viewed || texts.list !== undefined);
  if (count)
    return { disabled: false, meta: `${count}${complete ? '' : '+'} in this conversation` };
  return { disabled: complete, meta: complete ? 'None yet' : undefined };
}

export function useAreas({
  ports,
  ws,
  panels,
  auth,
  activeConversation,
}: {
  ports: Ports;
  ws: Workspace;
  panels: Panels;
  auth: HomeAuth;
  activeConversation: string | undefined;
}) {
  const buttons = {
    inbox: useRef<HTMLButtonElement>(null),
    files: useRef<HTMLButtonElement>(null),
    usage: useRef<HTMLButtonElement>(null),
    more: useRef<HTMLButtonElement>(null),
  };
  const inboxEnabled = Boolean(auth && auth !== 'signed-out' && !ws.signInRequired);
  const inboxStatus = useInboxStatus(ports, inboxEnabled);
  const files = useConversationFileList(
    ws.files.conversation,
    ws.files.items,
    ws.files.checked,
    ws.texts.list,
  );
  const usageId = ws.viewed ?? activeConversation ?? (ws.calling ? ws.live : undefined);
  const usageEnabled =
    Boolean(usageId) && (auth === 'signed-in' || auth === 'none') && !ws.signInRequired;
  const unread = inboxStatus.count;
  const areas: HeaderAreas = {
    inbox: inboxEnabled
      ? {
          count: unread,
          button: buttons.inbox,
          open: panels.inbox,
          toggle: panels.toggleInbox,
          meta: unread === undefined ? undefined : `${unread} unread`,
        }
      : undefined,
    files: {
      button: buttons.files,
      open: panels.area === 'files',
      toggle: panels.toggleFiles,
      ...fileSummary(files.length, ws),
    },
    usage: {
      button: buttons.usage,
      open: panels.area === 'usage',
      toggle: panels.toggleUsage,
      disabled: !usageEnabled,
    },
  };
  return { areas, buttons, inboxStatus, files, usageId, narrow: panels.narrow };
}

function ArtifactSide({
  ports,
  control,
  artifact,
  texts,
}: {
  ports: Ports;
  control: Workspace['artifact'];
  artifact: NonNullable<Workspace['artifact']['open']>;
  texts: Workspace['texts'];
}) {
  return (
    <div className="flex w-120 max-w-[45vw] shrink-0 border-l border-line">
      <ArtifactView ports={ports} artifact={artifact} control={control} texts={texts} />
    </div>
  );
}

/** The area beside the conversation: a shown text, one of Inbox, Files and Usage, or Tasks. */
export function SideAreas({
  ports,
  ws,
  panels,
  answer,
  tasksButton,
  activeConversation,
  side,
}: {
  ports: Ports;
  ws: Workspace;
  panels: Panels;
  answer: Answer | undefined;
  tasksButton: RefObject<HTMLButtonElement | null>;
  activeConversation: string | undefined;
  side: ReturnType<typeof useAreas>;
}) {
  const { buttons, inboxStatus, files, usageId } = side;
  // On a phone the areas open from More, so More takes the focus back.
  const opener = (own: RefObject<HTMLButtonElement | null>) => (panels.narrow ? buttons.more : own);
  // Without a sign-in the area closes its reads together with its button.
  if (panels.area === 'inbox' && side.areas.inbox)
    return (
      <InboxActivity
        {...{ ports, ws, panels, inboxStatus }}
        trigger={opener(buttons.inbox)}
        callConversation={activeConversation ?? (ws.calling ? ws.live : undefined)}
      />
    );
  if (panels.area === 'files')
    return <FilesActivity {...{ ports, ws, panels, files }} trigger={opener(buttons.files)} />;
  if (panels.area === 'usage' && usageId)
    return (
      <UsageActivity {...{ ports, ws, panels }} id={usageId} trigger={opener(buttons.usage)} />
    );
  if (panels.area) return null;
  if (panels.textInFront && ws.artifact.open)
    return (
      <ArtifactSide
        ports={ports}
        control={ws.artifact}
        artifact={ws.artifact.open}
        texts={ws.texts}
      />
    );
  return (
    <Activity
      {...{ ws, panels, answer }}
      api={ports.api}
      every={ports.env.every}
      trigger={opener(tasksButton)}
    />
  );
}
