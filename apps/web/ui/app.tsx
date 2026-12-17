import { useInboxStatus } from './use-inbox-status';
import { Tooltip } from 'radix-ui';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ComponentProps, MouseEvent, ReactNode, RefObject } from 'react';
import { ApiError } from '../platform/api';
import type { Answer } from './approval-card';
import { Button } from './button';
import { AudioRecovery } from './device-options';
import { CallElsewhere } from './call-elsewhere';
import { useCallView } from './call-view';
import { ConversationUsagePanel } from './conversation-usage';
import { DeleteDialog } from './delete-dialog';
import { Drawer } from './drawer';
import { Header } from './header';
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
import { focusTranscriptItem } from './message';
import { TasksPanel } from './tasks-panel';
import type { Workspace } from './workspace';
import { InboxActivity, Navigation, usePanels, type Panels } from './workspace-panels';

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
      {ws.calling && !reported && <CallElsewhere back={back} finish={() => ws.call.finish()} />}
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

type HeaderInbox = ComponentProps<typeof Header>['inbox'];

function WorkspaceHeader({
  ws,
  panels,
  settings,
  tasksButton,
  inbox,
  theme,
}: {
  ws: Workspace;
  panels: Panels;
  settings: ReturnType<typeof useSettingsEntry>;
  tasksButton: RefObject<HTMLButtonElement | null>;
  inbox: HeaderInbox;
  theme: Theme;
}) {
  return (
    <Header
      conversationsButton={settings.conversationsButton}
      tasksButton={tasksButton}
      {...(inbox && { inbox })}
      tasksOpen={panels.tasksOpen}
      title={ws.title}
      board={ws.board}
      otherActivity={ws.activityElsewhere}
      context={viewedCallContext(ws)}
      dark={theme.dark}
      autoApprove={ws.autoApprove}
      quiet={panels.tasksOpen || ws.board.waiting > 0}
      showConversations={panels.narrow || !panels.nav ? panels.showNav : undefined}
      toggleTasks={panels.toggleTasks}
      toggleTheme={theme.toggle}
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
  const callView = useCallView({
    ports,
    ws,
    auth,
    inSettings,
    answer,
    answerNotice: answerFeedback.notice && <AnswerNotice {...answerFeedback} />,
    costSettingsOpen: settings.section === 'cost-warnings',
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
  callStatus,
  activeConversation,
}: {
  ports: Ports;
  ws: Workspace;
  auth: HomeAuth;
  settings: ReturnType<typeof useSettingsEntry>;
  livePreferences: LivePreferences;
  callStatus: ReactNode;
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
      status={
        <>
          {callStatus}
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

/** The conversation whose usage is shown: none when it cannot be shown at all. */
function usageOf(ws: Workspace, auth: HomeAuth): string | undefined {
  return !ws.unavailable && auth && auth !== 'signed-out' ? ws.viewed : undefined;
}

function WorkspaceView({ ports, theme, ws, setupHint, finishAgents }: WorkspaceViewProps) {
  const panels = usePanels(ports);
  const tasksButton = useRef<HTMLButtonElement>(null);
  const inboxButton = useRef<HTMLButtonElement>(null);
  const { auth, settings, inSettings, livePreferences, answerFeedback, answer, callView } =
    useWorkspaceView(ports, ws, panels);
  const { callStatus, activeConversation, callScreen, fitted, workspace } = callView;
  const usage = usageOf(ws, auth);
  const inboxEnabled = Boolean(auth && auth !== 'signed-out' && !ws.signInRequired);
  const inboxStatus = useInboxStatus(ports, ws.inboxRevision, inboxEnabled);
  const inbox = inboxEnabled
    ? {
        count: inboxStatus.count,
        button: inboxButton,
        open: panels.inbox,
        narrow: panels.narrow,
        toggle: panels.toggleInbox,
      }
    : undefined;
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
          <WorkspaceHeader {...{ ws, panels, settings, tasksButton, theme, inbox }} />
          {!inSettings && callStatus}
          {setupHint}
          <AnswerNotice {...answerFeedback} />
          <AudioRecovery state={ws.state} resume={ws.call.resumeAudio} />
          {usage && (
            <ConversationUsagePanel
              key={`usage:${usage}`}
              ports={ports}
              id={usage}
              calling={activeConversation === usage}
              revision={ws.callStatusRevision}
            />
          )}
          <Content
            {...{ ws, panels, ports, answer, auth, livePreferences, activeConversation }}
            setupPanel={
              finishAgents && !fitted && <SetupAgents ports={ports} finish={finishAgents} />
            }
          />
        </main>
        {inbox?.open ? (
          <InboxActivity
            {...{ ports, ws, panels, inboxStatus }}
            trigger={inboxButton}
            callConversation={activeConversation ?? (ws.calling ? ws.live : undefined)}
          />
        ) : (
          <Activity {...{ ws, panels, answer }} every={ports.env.every} trigger={tasksButton} />
        )}
        <DeleteDialog deletion={ws.deletion} confirm={ws.remove} close={ws.cancelDelete} />
      </div>
      <WorkspaceSettings
        {...{ ports, ws, auth, settings, livePreferences, callStatus, activeConversation }}
      />
      {callScreen}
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
