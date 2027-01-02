import { Tooltip } from 'radix-ui';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { playableMedia } from '@ovh/core/contracts';
import { ApiError } from '../platform/api';
import type { Answer } from './approval-card';
import { ArtifactSheet, coveringArtifact } from './artifact-sheet';
import { Button } from './button';
import { AudioRecovery } from './device-options';
import { CallElsewhere } from './call-elsewhere';
import { ConnectionLine } from './connection-line';
import { DeleteDialog } from './delete-dialog';
import { useAuth } from './hooks';
import { EnvContext } from './env-context';
import { LayerContext } from './layers';
import type { Ports } from './hooks';
import { useLivePreferences } from './live-preferences';
import { SetupGate, type Theme } from './setup';
import { SetupAgents } from './setup-agents';
import { sectionOf } from './settings/pages';
import { SettingsPage } from './settings/settings-page';
import { WorkspaceSetup } from './setup-call';
import { CanvasScreen } from './canvas-screen';
import { useCanvas } from './canvas/use-canvas';
import { useAnswers } from './canvas/use-decisions';
import { Content, useMessageInput } from './conversation-content';
import { useCallDock } from './use-call-dock';
import type { Workspace } from './workspace';
import { Navigation, usePanels, type Panels } from './workspace-panels';
import { SideAreas, useAreas, WorkspaceHeader } from './workspace-side';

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
  finishLocal,
}: {
  ws: Workspace;
  leave: () => void;
  reported: boolean;
  finishLocal: () => void;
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
        <CallElsewhere back={back} finish={finishLocal} label="Call in progress" />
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

function useWorkspaceView(ports: Ports, ws: Workspace, panels: Panels, settingUp: boolean) {
  const auth = useAuth(ports);
  const signedIn = !ws.signInRequired && (auth === 'signed-in' || auth === 'none');
  const canvas = useCanvas(ports, { ready: signedIn && !settingUp, inCall: ws.calling });
  const answers = useAnswers(ports);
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
    onCanvas: canvas.shown,
    costSettingsOpen: settings.section === 'cost-warnings',
    showTasks: panels.showTasks,
    openCostSettings: inSettings ? ports.env.route.replace : ports.env.route.go,
  });
  const livePreferences = useLivePreferences(ports.api, ports.env, {
    workspace: ws,
    section: settings.section,
    displayedCall: callView.displayedCall,
  });
  const message = useMessageInput({ ports, ws, answer, panels, auth, livePreferences });
  return {
    ...{ auth, signedIn, settings, inSettings, livePreferences, answerFeedback, answer },
    ...{ callView, canvas, answers, message },
  };
}

interface WorkspaceViewProps {
  ports: Ports;
  theme: Theme;
  ws: Workspace;
  setupHint: ReactNode;
  finishAgents: (() => void) | undefined;
}

/** What lies over the working view: the canvas, the full screen call and the settings. */
function CoveringViews({
  ports,
  ws,
  panels,
  theme,
  view,
}: {
  ports: Ports;
  ws: Workspace;
  panels: Panels;
  theme: Theme;
  view: ReturnType<typeof useWorkspaceView>;
}) {
  const { auth, settings, inSettings, livePreferences, callView, canvas, message } = view;
  const { settingsStatus, activeConversation, fullscreenView, finishLocal } = callView;
  return (
    <>
      {canvas.shown && (
        <CanvasScreen
          {...{ ports, ws, panels, callView, message }}
          answers={view.answers}
          signedIn={view.signedIn && canvas.ready}
          leave={canvas.leave}
        />
      )}
      {!inSettings && fullscreenView}
      {settings.section !== undefined && (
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
                finishLocal={finishLocal}
              />
            </>
          }
        />
      )}
    </>
  );
}

function WorkspaceView({ ports, theme, ws, setupHint, finishAgents }: WorkspaceViewProps) {
  const { open } = ws.artifact;
  const type = open?.data.file?.mediaType ?? '';
  const panels = usePanels(ports, open?.id, type === 'text/html' || playableMedia(type));
  const tasksButton = useRef<HTMLButtonElement>(null);
  const view = useWorkspaceView(ports, ws, panels, !!finishAgents);
  const { auth, settings, inSettings, livePreferences, answerFeedback, answer, callView } = view;
  const { canvas, message } = view;
  // Another view lies over the conversation.
  const hidden = inSettings || canvas.shown;
  const { notice, dock, activeConversation, fitted, workspace, fullscreenOpen } = callView;
  const side = useAreas({ ports, ws, panels, auth, activeConversation });
  const setupPanel = finishAgents && !fitted && <SetupAgents ports={ports} finish={finishAgents} />;
  // On a phone the shown text covers the whole conversation, which waits underneath.
  const covering = coveringArtifact(ws, panels, !!setupPanel);

  return (
    <Tooltip.Provider delayDuration={300}>
      {/* Stays mounted behind settings, so the call, the draft and the scroll position survive. */}
      <div
        ref={workspace}
        className={`flex h-[var(--visible-height,100dvh)] overflow-clip bg-bg text-ink workspace-box fixed inset-x-0 top-[var(--visible-top,0px)] ${fitted ? 'call-workspace' : ''}`}
        inert={hidden || fullscreenOpen}
      >
        <div className="contents" inert={!!covering}>
          <Navigation
            ports={ports}
            ws={ws}
            panels={panels}
            signedIn={auth === 'signed-in'}
            settingsButton={settings.settingsButton}
            settings={settings.show}
            canvas={canvas.open}
          />
          <main className="flex min-w-0 flex-1 flex-col">
            <WorkspaceHeader
              {...{ ws, panels, settings, tasksButton }}
              areas={side.areas}
              moreButton={side.buttons.more}
              clock={callView.clock}
              fullscreen={callView.fullscreen}
            />
            <ConnectionLine ws={ws} />
            {!inSettings && notice}
            {setupHint}
            <AnswerNotice {...answerFeedback} />
            <Content
              {...{ ws, panels, ports, answer, auth, livePreferences, activeConversation }}
              {...message}
              textCovered={fullscreenOpen || hidden}
              dock={hidden ? null : dock}
              covered={canvas.shown}
              setupPanel={setupPanel}
            />
          </main>
          <SideAreas
            {...{ ports, ws, panels, answer, tasksButton, activeConversation }}
            side={side}
          />
        </div>
        <ArtifactSheet {...{ ports, ws, panels }} artifact={covering} {...callView.sheet} />
        <DeleteDialog deletion={ws.deletion} confirm={ws.remove} close={ws.cancelDelete} />
      </div>
      <CoveringViews {...{ ports, ws, panels, theme, view }} />
    </Tooltip.Provider>
  );
}

export function App({ ports }: { ports: Ports }) {
  return (
    <LayerContext value={ports.env.route.layer}>
      <EnvContext value={ports.env}>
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
      </EnvContext>
    </LayerContext>
  );
}
