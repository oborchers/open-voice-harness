import { SettingsDialog } from './settings-dialog';
import { ShieldQuestion } from 'lucide-react';
import { Tooltip } from 'radix-ui';
import { useEffect, useRef, useState } from 'react';
import type { ComponentProps, ReactNode, Ref } from 'react';
import { narrowQuery, touchQuery } from '../platform/browser';
import { ApiError } from '../platform/api';
import type { Answer } from './approval-card';
import { Button } from './button';
import { AudioRecovery } from './device-options';
import { CallElsewhere } from './call-elsewhere';
import { Composer } from './composer';
import { ConversationList } from './conversation-list';
import { DeleteDialog } from './delete-dialog';
import { Drawer } from './drawer';
import { DropZone } from './drop-zone';
import { Header } from './header';
import { Home, type HomeAuth } from './home';
import { useAuth, useMedia, usePreference } from './hooks';
import type { Ports } from './hooks';
import { SetupGate, type Theme } from './setup';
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
      {ws.viewed === ws.live && first && !panels.tasksOpen && (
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
}: {
  ws: Workspace;
  auth: HomeAuth;
  input: ComponentProps<typeof Home>['input'];
  attach: ComponentProps<typeof DropZone>['add'];
  elsewhere: ReactNode;
}) {
  const connecting =
    ws.state.phase === 'starting' || (ws.state.phase === 'reconnecting' && ws.awaitingCall);
  return (
    <DropZone add={ws.calling ? undefined : attach}>
      <Home
        auth={auth}
        input={input}
        folder={ws.folder}
        notice={ws.notice}
        connecting={connecting}
        busy={ws.calling}
        start={ws.start}
        cancel={ws.call.finish}
      />
      {!connecting && elsewhere}
    </DropZone>
  );
}

function Content({ ws, panels, ports, answer, auth }: ContentProps) {
  const { state, call, viewed, live, calling } = ws;
  const { draft, attach, asked } = useInput(ports, ws, answer);
  const [stopError, setStopError] = useState<string>();
  const currentTyped = ws.currentTyped;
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
  };
  const finish = () => call.finish();
  const elsewhere = calling && live && <CallElsewhere back={() => ws.open(live)} finish={finish} />;
  if (!viewed)
    return <HomeContent ws={ws} auth={auth} input={input} attach={attach} elsewhere={elsewhere} />;
  const here = calling && (viewed === live || state.phase === 'starting');
  const writable = here || !calling;
  return (
    <DropZone add={writable ? attach : undefined}>
      {(stopError ?? ws.notice) && (
        <p role="alert" className="px-4 py-1 text-center text-sm text-warn">
          {stopError ?? ws.notice}
        </p>
      )}
      <Thread
        key={viewed}
        env={ports.env}
        items={ws.items}
        inCall={here}
        playing={state.playing === true}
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
          start={() => ws.resume(viewed)}
          finish={finish}
        />
      ) : (
        elsewhere
      )}
    </DropZone>
  );
}
interface ContentProps {
  auth: HomeAuth;
  ws: Workspace;
  panels: Panels;
  ports: Ports;
  answer: Answer | undefined;
}
function emptyText(ws: Workspace, here: boolean): string {
  if (ws.historyFailed) return 'This conversation could not be loaded.';
  if (ws.loading) return 'Loading';
  return here ? 'Speak after the tone.' : 'Nothing here yet.';
}

function Navigation({ ws, panels, signedIn, settings, settingsButton }: NavigationProps) {
  const page = ws.conversations.page;
  const then = (action: () => void) => () => {
    action();
    panels.close();
  };
  const list = (
    <ConversationList
      items={page?.conversations ?? []}
      current={ws.viewed}
      more={page?.nextCursor !== undefined}
      failed={ws.conversations.failed}
      signedIn={signedIn}
      settings={settings}
      settingsButton={settingsButton}
      open={(id) => then(() => ws.open(id))()}
      home={then(ws.home)}
      loadMore={ws.conversations.loadMore}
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
  ws: Workspace;
  panels: Panels;
  signedIn: boolean;
  settings: () => void;
  settingsButton: Ref<HTMLButtonElement>;
}

function Activity({ ws, panels, answer }: ActivityProps) {
  const panel = <TasksPanel board={ws.board} answer={answer} close={panels.hideTasks} />;
  if (panels.narrow)
    return (
      <Drawer open={panels.drawer === 'tasks'} close={panels.close} side="right" title="Tasks">
        {panel}
      </Drawer>
    );
  return panels.tasks ? (
    <div className="flex w-88 shrink-0 flex-col border-l border-line">{panel}</div>
  ) : null;
}

interface ActivityProps {
  ws: Workspace;
  panels: Panels;
  answer: Answer | undefined;
}

function useSettingsEntry(closePanels: () => void) {
  const [open, setOpen] = useState(false);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const conversationsButton = useRef<HTMLButtonElement>(null);
  return {
    conversationsButton,
    settingsButton,
    showVoice: () => {
      closePanels();
      setOpen(true);
    },
    dialog: {
      open,
      close: () => setOpen(false),
      restoreFocus: () => (settingsButton.current ?? conversationsButton.current)?.focus(),
    },
  };
}

function WorkspaceView({ ports, theme, ws }: { ports: Ports; theme: Theme; ws: Workspace }) {
  const [answerNotice, setAnswerNotice] = useState<string>();
  const panels = usePanels(ports);
  const auth = useAuth(ports);
  const settings = useSettingsEntry(panels.close);
  const sendAnswer: Answer = async (value) => {
    setAnswerNotice(undefined);
    try {
      await ports.api.answer(value);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409 && error.reason) {
        panels.close();
        setAnswerNotice(error.reason);
      }
      throw error;
    }
  };
  const answer: Answer | undefined = auth && auth !== 'signed-out' ? sendAnswer : undefined;
  // The live transcript carries its own "Waiting for approval" line.
  const viewedLive = ws.viewed && ws.viewed === ws.live;
  return (
    <Tooltip.Provider delayDuration={300}>
      <div className="flex h-dvh overflow-hidden bg-bg text-ink">
        <Navigation
          ws={ws}
          panels={panels}
          signedIn={auth === 'signed-in'}
          settingsButton={settings.settingsButton}
          settings={settings.showVoice}
        />
        <main className="flex min-w-0 flex-1 flex-col">
          <Header
            conversationsButton={settings.conversationsButton}
            title={ws.title}
            board={ws.board}
            dark={theme.dark}
            autoApprove={ws.autoApprove}
            quiet={panels.tasksOpen || (!!viewedLive && ws.board.waiting > 0)}
            showConversations={panels.narrow || !panels.nav ? panels.showNav : undefined}
            toggleTasks={panels.toggleTasks}
            toggleTheme={theme.toggle}
          />
          {answerNotice && (
            <div className="flex items-center justify-between gap-2 px-4 py-1 text-sm text-warn">
              <p role="alert" className="max-h-24 min-w-0 overflow-auto break-words">
                {answerNotice}
              </p>
              <Button size="sm" variant="ghost" onClick={() => setAnswerNotice(undefined)}>
                Dismiss
              </Button>
            </div>
          )}
          <AudioRecovery state={ws.state} resume={ws.call.resumeAudio} />
          <Content ws={ws} panels={panels} ports={ports} answer={answer} auth={auth} />
        </main>
        <Activity ws={ws} panels={panels} answer={answer} />
        <SettingsDialog
          {...settings.dialog}
          api={ports.api}
          env={ports.env}
          device={ports.device}
        />
        <DeleteDialog deletion={ws.deletion} confirm={ws.remove} close={ws.cancelDelete} />
      </div>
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
