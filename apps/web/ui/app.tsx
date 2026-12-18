import { useInboxStatus } from './use-inbox-status';
import { Tooltip } from 'radix-ui';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { MouseEvent, ReactNode, RefObject } from 'react';
import { ApiError } from '../platform/api';
import type { Answer } from './approval-card';
import { Button } from './button';
import { AudioRecovery } from './device-options';
import { CallElsewhere } from './call-elsewhere';
import { DeleteDialog } from './delete-dialog';
import { Drawer } from './drawer';
import { Header, type HeaderProps } from './header';
import { type HomeAuth } from './home';
import { useAuth } from './hooks';
import type { Ports } from './hooks';
import { useLivePreferences, type LivePreferences } from './live-preferences';
import { SetupGate, type Theme } from './setup';
import { SetupAgents } from './setup-agents';
import { sectionOf } from './settings/pages';
import { SettingsPage } from './settings/settings-page';
import { WorkspaceSetup } from './setup-call';
import { Content } from './conversation-content';
import { useCallDock } from './use-call-dock';
import { focusTranscriptItem } from './message';
import { TasksPanel } from './tasks-panel';
import type { Workspace } from './workspace';
import { useConversationFileList } from './conversation-files';
import {
  FilesActivity,
  InboxActivity,
  Navigation,
  UsageActivity,
  usePanels,
  type Panels,
} from './workspace-panels';

function Activity({ ws, panels, answer, every, trigger }: ActivityProps) {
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
    if (panels.narrow) {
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
      heading={heading}
      visit={visit}
      narrow={panels.narrow}
      close={() => {
        panels.hideTasks();
        if (!panels.narrow) restoreFocus();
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
  if (panels.narrow)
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
  every: Ports['env']['every'];
  ws: Workspace;
  panels: Panels;
  answer: Answer | undefined;
  trigger: RefObject<HTMLButtonElement | null>;
}

function useSettingsEntry({ env }: Ports, closePanels: () => void) {
  const { route } = env;
  const section = sectionOf(useSyncExternalStore(route.watch, route.path));
  const open = section !== undefined;
  const wasOpen = useRef(open);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const conversationsButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (wasOpen.current && !open) (settingsButton.current ?? conversationsButton.current)?.focus();
    wasOpen.current = open;
  }, [open]);
  return {
    section,
    conversationsButton,
    settingsButton,
    show: () => {
      closePanels();
      route.go('/settings');
    },
  };
}

/** The conversation is out of view in settings; a running call and open requests stay visible. */
function SettingsStatus({
  ws,
  leave,
  reported,
}: {
  ws: Workspace;
  leave: () => void;
  reported: boolean;
}) {
  const back = () => {
    // Name the view first, so leaving settings lands on it.
    if (ws.live) ws.open(ws.live);
    leave();
  };
  return (
    <>
      <AudioRecovery state={ws.state} resume={ws.call.resumeAudio} />
      {ws.selectedBoard.waiting > 0 && (
        <p role="status" className="flex justify-center gap-2 px-4 py-2 text-sm text-warn">
          {ws.selectedBoard.summary} in the selected conversation.
          <button type="button" className="cursor-pointer underline" onClick={back}>
            Open conversation
          </button>
        </p>
      )}
      {ws.calling && !reported && (
        <CallElsewhere back={back} finish={() => ws.call.finish()} label="Call in progress" />
      )}
    </>
  );
}

function useAnswerFeedback(ports: Ports, closePanels: () => void, viewed: string | undefined) {
  const [notice, setNotice] = useState<{ owner: string | undefined; text: string }>();
  const send: Answer = async (value) => {
    setNotice(undefined);
    try {
      await ports.api.answer(value);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && error.reason) {
        closePanels();
        setNotice({ owner: viewed, text: error.reason });
      }
      throw error;
    }
  };
  return {
    notice: notice?.owner === viewed ? notice?.text : undefined,
    send,
    dismiss: () => setNotice(undefined),
  };
}

function viewedCallContext({ calling, viewed, live, state }: Workspace) {
  if (calling && ((viewed && viewed === live) || state.phase === 'starting'))
    return state.context ?? null;
}

function AnswerNotice({ notice, dismiss }: ReturnType<typeof useAnswerFeedback>) {
  if (!notice) return null;
  return (
    <div className="flex items-center justify-between gap-2 px-4 py-1 text-sm text-warn">
      <p role="alert" className="max-h-24 min-w-0 overflow-auto break-words">
        {notice}
      </p>
      <Button size="sm" variant="ghost" onClick={dismiss}>
        Dismiss
      </Button>
    </div>
  );
}

interface HeaderAreas {
  inbox: HeaderProps['inbox'];
  files: HeaderProps['files'];
  usage: HeaderProps['usage'];
}

function WorkspaceHeader({
  ws,
  panels,
  settings,
  tasksButton,
  areas,
  moreButton,
  clock,
}: {
  moreButton: RefObject<HTMLButtonElement | null>;
  ws: Workspace;
  panels: Panels;
  settings: ReturnType<typeof useSettingsEntry>;
  tasksButton: RefObject<HTMLButtonElement | null>;
  areas: HeaderAreas;
  clock: ReactNode;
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
        count: board.waiting || undefined,
        meta: board.waiting
          ? `${board.waiting} waiting for you`
          : running
            ? `${running} running`
            : undefined,
      }}
      narrow={panels.narrow}
      moreButton={moreButton}
      clock={clock}
      board={board}
      otherActivity={ws.activityElsewhere}
      context={viewedCallContext(ws)}
      autoApprove={ws.autoApprove}
      quiet={panels.tasksOpen || ws.board.waiting > 0}
      showConversations={panels.narrow || !panels.nav ? panels.showNav : undefined}
      toggleTasks={panels.toggleTasks}
    />
  );
}

function useWorkspaceView(ports: Ports, ws: Workspace, panels: Panels) {
  const auth = useAuth(ports);
  const settings = useSettingsEntry(ports, panels.close);
  const inSettings = settings.section !== undefined;
  const answerFeedback = useAnswerFeedback(ports, panels.close, ws.viewed);
  const answer: Answer | undefined =
    ws.viewedSelected && auth && auth !== 'signed-out' ? answerFeedback.send : undefined;
  const callView = useCallDock({
    ports,
    ws,
    auth,
    inSettings,
    costSettingsOpen: settings.section === 'cost-warnings',
    showTasks: panels.showTasks,
    openCostSettings: inSettings ? ports.env.route.replace : ports.env.route.go,
  });
  const livePreferences = useLivePreferences(ports.api, ports.env, {
    workspace: ws,
    section: settings.section,
    displayedCall: callView.displayedCall,
  });
  return { auth, settings, inSettings, livePreferences, answerFeedback, answer, callView };
}

interface WorkspaceViewProps {
  ports: Ports;
  theme: Theme;
  ws: Workspace;
  setupHint: ReactNode;
  finishAgents: (() => void) | undefined;
}

function WorkspaceSettings({
  ports,
  ws,
  auth,
  settings,
  livePreferences,
  settingsStatus,
  activeConversation,
  theme,
}: {
  theme: Theme;
  ports: Ports;
  ws: Workspace;
  auth: HomeAuth;
  settings: ReturnType<typeof useSettingsEntry>;
  livePreferences: LivePreferences;
  settingsStatus: ReactNode;
  activeConversation: string | undefined;
}) {
  if (settings.section === undefined) return null;
  return (
    <SettingsPage
      page={settings.section}
      ports={ports}
      auth={auth}
      calling={ws.calling}
      folder={ws.folder}
      livePreferences={livePreferences}
      theme={theme}
      status={
        <>
          {settingsStatus}
          <SettingsStatus
            ws={ws}
            leave={ports.env.route.home}
            reported={activeConversation !== undefined}
          />
        </>
      }
    />
  );
}

function useAreas({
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
  const inboxStatus = useInboxStatus(ports, ws.inboxRevision, inboxEnabled);
  const files = useConversationFileList(ws.files.conversation, ws.items, ws.files.checked);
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
      disabled: files.length === 0,
      meta: files.length ? `${files.length} in this conversation` : 'None yet',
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

/** The area beside the conversation: one of Inbox, Files and Usage, or Tasks. */
function SideAreas({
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
  if (panels.area === 'inbox')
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
  return <Activity {...{ ws, panels, answer }} every={ports.env.every} trigger={tasksButton} />;
}

function WorkspaceView({ ports, theme, ws, setupHint, finishAgents }: WorkspaceViewProps) {
  const panels = usePanels(ports);
  const tasksButton = useRef<HTMLButtonElement>(null);
  const { auth, settings, inSettings, livePreferences, answerFeedback, answer, callView } =
    useWorkspaceView(ports, ws, panels);
  const { settingsStatus, notice, dock, activeConversation, fitted, workspace } = callView;
  const side = useAreas({ ports, ws, panels, auth, activeConversation });

  return (
    <Tooltip.Provider delayDuration={300}>
      {/* Stays mounted behind settings, so the call, the draft and the scroll position survive. */}
      <div
        ref={workspace}
        className={`flex h-[var(--visible-height,100dvh)] overflow-hidden bg-bg text-ink ${fitted ? 'call-workspace fixed inset-x-0 top-[var(--visible-top,0px)]' : ''}`}
        inert={inSettings}
      >
        <Navigation
          ports={ports}
          ws={ws}
          panels={panels}
          signedIn={auth === 'signed-in'}
          settingsButton={settings.settingsButton}
          settings={settings.show}
        />
        <main className="flex min-w-0 flex-1 flex-col">
          <WorkspaceHeader
            {...{ ws, panels, settings, tasksButton }}
            areas={side.areas}
            moreButton={side.buttons.more}
            clock={callView.clock}
          />
          {!inSettings && notice}
          {setupHint}
          <AnswerNotice {...answerFeedback} />
          <Content
            {...{ ws, panels, ports, answer, auth, livePreferences, activeConversation }}
            dock={inSettings ? null : dock}
            setupPanel={
              finishAgents && !fitted && <SetupAgents ports={ports} finish={finishAgents} />
            }
          />
        </main>
        <SideAreas
          {...{ ports, ws, panels, answer, tasksButton, activeConversation }}
          side={side}
        />
        <DeleteDialog deletion={ws.deletion} confirm={ws.remove} close={ws.cancelDelete} />
      </div>
      <WorkspaceSettings
        {...{
          ports,
          ws,
          auth,
          settings,
          livePreferences,
          settingsStatus,
          activeConversation,
          theme,
        }}
      />
    </Tooltip.Provider>
  );
}

export function App({ ports }: { ports: Ports }) {
  return (
    <SetupGate
      ports={ports}
      workspace={(setup, theme) => (
        <WorkspaceSetup
          ports={ports}
          setup={setup}
          theme={theme}
          workspace={(ws, setupHint, finishAgents) => (
            <WorkspaceView {...{ ports, theme, ws, setupHint, finishAgents }} />
          )}
        />
      )}
    />
  );
}
