import { ShieldQuestion } from 'lucide-react';
import { Tooltip } from 'radix-ui';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ComponentProps, MouseEvent, ReactNode, Ref, RefObject } from 'react';
import { narrowQuery, touchQuery } from '../platform/browser';
import { ApiError } from '../platform/api';
import type { Answer } from './approval-card';
import { Button } from './button';
import { AudioRecovery } from './device-options';
import { CallElsewhere } from './call-elsewhere';
import { useCallView } from './call-view';
import { Composer } from './composer';
import { ConversationUsagePanel } from './conversation-usage';
import { CostWarningNotice, costWarningNotice, useCostWarnings } from './cost-warnings';
import { ConversationList, useConversationDownload } from './conversation-list';
import { useConversationSearch } from './conversation-search';
import { DeleteDialog } from './delete-dialog';
import { Drawer } from './drawer';
import { DropZone } from './drop-zone';
import { Header } from './header';
import { Home, type HomeAuth } from './home';
import { useAuth, useMedia, usePreference } from './hooks';
import type { Ports } from './hooks';
import { useLivePreferences, type LivePreferences } from './live-preferences';
import { focusTranscriptItem } from './message';
import { SetupGate, type Theme } from './setup';
import { sectionOf } from './settings/pages';
import { SettingsPage } from './settings/settings-page';
import { SetupCall } from './setup-call';
import { TasksPanel } from './tasks-panel';
import { Thread } from './thread';
import { useInput } from './use-input';
import { useWorkspace } from './workspace';
import type { Workspace } from './workspace';

/** Side bars stay as the user left them; on narrow screens they are drawers. */
function usePanels(ports: Ports) {
  const narrow = useMedia(ports, narrowQuery);
  const [nav, setNav] = usePreference(ports, 'ovh.conversations', true);
  const [tasks, setTasks] = usePreference(ports, 'ovh.tasks', false);
  const [drawer, setDrawer] = useState<'nav' | 'tasks'>();
  return {
    narrow,
    nav,
    tasks,
    drawer,
    tasksOpen: narrow ? drawer === 'tasks' : tasks,
    close: () => setDrawer(undefined),
    showNav: () => (narrow ? setDrawer('nav') : setNav(true)),
    hideNav: () => setNav(false),
    toggleTasks: () => (narrow ? setDrawer('tasks') : setTasks(!tasks)),
    showTasks: () => (narrow ? setDrawer('tasks') : setTasks(true)),
    hideTasks: () => (narrow ? setDrawer(undefined) : setTasks(false)),
  };
}
type Panels = ReturnType<typeof usePanels>;

function Waiting({ ws, panels }: { ws: Workspace; panels: Panels }) {
  const first = ws.board.loose[0] ?? ws.board.tasks.flatMap((task) => task.approvals)[0];
  return (
    <>
      {ws.working && (
        <p role="status" className="self-start text-sm text-muted motion-safe:animate-pulse">
          Working on it
        </p>
      )}
      {first && !panels.tasksOpen && (
        <button
          type="button"
          className="flex cursor-pointer items-center gap-2 self-start text-sm text-muted hover:text-ink"
          onClick={panels.showTasks}
        >
          <ShieldQuestion className="size-4" /> Waiting for{' '}
          {first.kind === 'permission' ? 'approval' : 'an answer'}
        </button>
      )}
    </>
  );
}

function HomeContent({
  ws,
  auth,
  input,
  attach,
  elsewhere,
  reported,
}: {
  ws: Workspace;
  auth: HomeAuth;
  input: ComponentProps<typeof Home>['input'];
  attach: ComponentProps<typeof DropZone>['add'];
  elsewhere: ReactNode;
  reported: boolean;
}) {
  const connecting =
    ws.state.phase === 'starting' || (ws.state.phase === 'reconnecting' && ws.awaitingCall);
  return (
    <DropZone add={ws.calling || reported ? undefined : attach}>
      <Home
        auth={auth}
        input={input}
        notice={ws.notice}
        connecting={connecting}
        busy={ws.calling || reported}
        callReported={reported}
        start={ws.start}
        cancel={ws.call.finish}
      />
      {!connecting && elsewhere}
    </DropZone>
  );
}

function callInView(ws: Workspace, activeConversation: string | undefined) {
  const { calling, viewed, live, state, call } = ws;
  const here = calling && (viewed === live || state.phase === 'starting');
  return {
    here,
    writable:
      !ws.searchDestination?.unavailable &&
      (here || (!calling && (!activeConversation || viewed === activeConversation))),
    elsewhere: calling && live && !activeConversation && (
      <CallElsewhere back={() => ws.open(live)} finish={call.finish} />
    ),
  };
}

function Content({
  ws,
  panels,
  ports,
  answer,
  auth,
  livePreferences,
  activeConversation,
}: ContentProps) {
  const { state, call, viewed, currentTyped } = ws;
  const { here, writable, elsewhere } = callInView(ws, activeConversation);
  const { draft, attach, asked } = useInput(ports, ws, answer);
  const [stopError, setStopError] = useState<string>();
  const stopMessage = () => {
    if (!viewed || !currentTyped) return;
    setStopError(undefined);
    void ports.api.cancelMessage(viewed, currentTyped.id).catch(() => {
      setStopError('The message could not be stopped. Try again.');
    });
  };
  const input = {
    draft,
    ...(asked ? { asked } : {}),
    touch: useMedia(ports, touchQuery),
    livePreferences,
  };
  const warning = <CallWarning state={state} keepCall={call.keepCall} />;
  if (!viewed)
    return (
      <>
        {warning}
        <HomeContent
          ws={ws}
          auth={auth}
          input={input}
          attach={attach}
          elsewhere={elsewhere}
          reported={activeConversation !== undefined}
        />
      </>
    );
  return (
    <DropZone add={writable ? attach : undefined}>
      {warning}
      {(stopError ?? ws.notice) && (
        <p role="alert" className="px-4 py-1 text-center text-sm text-warn">
          {stopError ?? ws.notice}
        </p>
      )}
      <Thread
        key={viewed}
        ports={ports}
        files={ws.files}
        items={ws.items}
        destination={ws.searchDestination}
        openingResult={ws.searchTarget !== undefined}
        inCall={here}
        playing={state.playing === true}
        sentCount={ws.sentCount}
        empty={emptyText(ws, here)}
        footer={<Waiting ws={ws} panels={panels} />}
      />
      {writable ? (
        <Composer
          {...input}
          state={state}
          inCall={here}
          interrupt={() => call.stopPlayback()}
          muted={ws.muted}
          toggleMute={ws.toggleMute}
          {...(currentTyped ? { stopMessage } : {})}
          {...(!activeConversation ? { start: () => ws.resume(viewed) } : {})}
          {...(!activeConversation ? { finish: call.finish } : {})}
        />
      ) : (
        elsewhere
      )}
    </DropZone>
  );
}
function CallWarning({
  state,
  keepCall,
}: {
  state: Workspace['state'];
  keepCall: (() => void) | undefined;
}) {
  const message = state.idleWarning ?? state.providerWarning;
  if (!message) return null;
  return (
    <div className="flex items-center justify-center gap-2 px-4 py-1 text-sm text-warn">
      <p role="status">{message}</p>
      {state.idleWarning && <Button onClick={keepCall}>Continue</Button>}
    </div>
  );
}
interface ContentProps {
  auth: HomeAuth;
  ws: Workspace;
  panels: Panels;
  ports: Ports;
  answer: Answer | undefined;
  livePreferences: LivePreferences;
  activeConversation: string | undefined;
}
function emptyText(ws: Workspace, here: boolean): string {
  if (ws.searchDestination?.unavailable) return 'This search result is no longer available.';
  if (ws.historyFailed) return 'This conversation could not be loaded.';
  if (ws.loading) return 'Loading';
  return here ? 'Speak after the tone.' : 'Nothing here yet.';
}

function Navigation({ ws, panels, signedIn, settings, settingsButton, ports }: NavigationProps) {
  const page = ws.conversations.page;
  const download = useConversationDownload(ws.download);
  const search = useConversationSearch(ports);
  const then = (action: () => void) => () => {
    action();
    panels.close();
  };
  const list = (
    <ConversationList
      items={page?.conversations ?? []}
      folder={ws.folder}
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
    leave();
    if (ws.live) ws.open(ws.live);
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

function WorkspaceHeader({
  ws,
  panels,
  settings,
  tasksButton,
  theme,
}: {
  ws: Workspace;
  panels: Panels;
  settings: ReturnType<typeof useSettingsEntry>;
  tasksButton: RefObject<HTMLButtonElement | null>;
  theme: Theme;
}) {
  return (
    <Header
      conversationsButton={settings.conversationsButton}
      tasksButton={tasksButton}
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
  const costs = costWarningNotice(
    useCostWarnings(
      ports,
      !ws.signInRequired &&
        (auth === 'signed-in' || auth === 'none') &&
        settings.section !== 'cost-warnings',
    ),
  );
  const callView = useCallView({
    ports,
    ws,
    auth,
    inSettings,
    answer,
    answerNotice: answerFeedback.notice && <AnswerNotice {...answerFeedback} />,
    costs,
  });
  const livePreferences = useLivePreferences(ports.api, ports.env, {
    workspace: ws,
    section: settings.section,
    displayedCall: callView.displayedCall,
  });
  return { auth, settings, inSettings, livePreferences, answerFeedback, answer, callView, costs };
}

function WorkspaceView({ ports, theme, ws }: { ports: Ports; theme: Theme; ws: Workspace }) {
  const panels = usePanels(ports);
  const tasksButton = useRef<HTMLButtonElement>(null);
  const { auth, settings, inSettings, livePreferences, answerFeedback, answer, callView, costs } =
    useWorkspaceView(ports, ws, panels);
  const { callStatus, activeConversation, callScreen, fitted, workspace } = callView;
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
          <WorkspaceHeader {...{ ws, panels, settings, tasksButton, theme }} />
          {!inSettings && callStatus}
          {!inSettings && (
            <CostWarningNotice
              reading={costs}
              open={ports.env.route.go}
              className="border-b border-line px-4 py-1"
            />
          )}
          <AnswerNotice {...answerFeedback} />
          <AudioRecovery state={ws.state} resume={ws.call.resumeAudio} />
          {ws.viewed && auth && auth !== 'signed-out' && (
            <ConversationUsagePanel
              key={`usage:${ws.viewed}`}
              ports={ports}
              id={ws.viewed}
              calling={activeConversation === ws.viewed}
              revision={ws.callStatusRevision}
            />
          )}
          <Content
            ws={ws}
            panels={panels}
            ports={ports}
            answer={answer}
            auth={auth}
            livePreferences={livePreferences}
            activeConversation={activeConversation}
          />
        </main>
        <Activity
          every={ports.env.every}
          ws={ws}
          panels={panels}
          answer={answer}
          trigger={tasksButton}
        />
        <DeleteDialog deletion={ws.deletion} confirm={ws.remove} close={ws.cancelDelete} />
      </div>
      {settings.section !== undefined && (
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
              <CostWarningNotice
                reading={costs}
                open={ports.env.route.replace}
                className="border-b border-line px-4 py-1"
              />
              <SettingsStatus
                ws={ws}
                leave={ports.env.route.home}
                reported={activeConversation !== undefined}
              />
            </>
          }
        />
      )}
      {callScreen}
    </Tooltip.Provider>
  );
}

function WorkspaceApp({
  ports,
  firstCall,
  theme,
  finishSetup,
}: {
  ports: Ports;
  firstCall: boolean;
  theme: Theme;
  finishSetup: () => void;
}) {
  const ws = useWorkspace(ports);
  const active = ws.state.phase === 'active';
  useEffect(() => {
    if (firstCall && active) finishSetup();
  }, [firstCall, active, finishSetup]);
  return firstCall && !active ? (
    <SetupCall ports={ports} theme={theme} ws={ws} skip={finishSetup} />
  ) : (
    <WorkspaceView ports={ports} theme={theme} ws={ws} />
  );
}

export function App({ ports }: { ports: Ports }) {
  return (
    <SetupGate
      ports={ports}
      workspace={(firstCall, theme, finishSetup) => (
        <WorkspaceApp ports={ports} firstCall={firstCall} theme={theme} finishSetup={finishSetup} />
      )}
    />
  );
}
