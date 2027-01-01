import { useEffect, useLayoutEffect, useRef, type ComponentProps, type ReactNode } from 'react';
import { fitVisualViewport } from '../platform/visual-viewport';
import { ActiveCall, LocalCallEndStatus, useActiveCall } from './active-call';
import { ArtifactCallBar } from './artifact-call-bar';
import { CallClock, CallDock, finishCall } from './call-dock';
import { useFullscreenCall } from './use-fullscreen-call';
import { CostWarningNotice, costWarningNotice, useCostWarnings } from './cost-warnings';
import { dockState } from './dock-state';
import type { HomeAuth } from './home';
import type { Ports } from './hooks';
import type { Workspace } from './workspace';
import { useConversation } from './conversation-queries';
import type { Conversation } from '@ovh/core/contracts';

type Reading = ReturnType<typeof useActiveCall>;

const titleFields = ({ title, titleSource }: Conversation) => ({
  title,
  ...(titleSource ? { titleSource } : {}),
});

function titledCall(reading: Reading, ws: Workspace, title: Conversation | undefined): Reading {
  const { call } = reading;
  if (
    ws.state.status === 'resume_expired' &&
    call?.reloadRemainingMs !== undefined &&
    call.conversationId === ws.live
  )
    return { ...reading, call: null };
  // The list reads this conversation too, so both show the same name.
  return call && title ? { ...reading, call: { ...call, ...titleFields(title) } } : reading;
}

/** Questions and approvals wait in the call's conversation; one tap leads to them from anywhere. */
function waitingRequests(ws: Workspace, id: string | undefined, showTasks: () => void) {
  const { waiting } = ws.selectedBoard;
  if (!id || !waiting || id !== ws.live) return undefined;
  const first = ws.selectedBoard.loose[0] ?? ws.selectedBoard.tasks.flatMap((t) => t.approvals)[0];
  return {
    label: `Waiting for ${first?.kind === 'permission' ? 'approval' : 'an answer'}`,
    open: () => {
      ws.open(id);
      showTasks();
    },
  };
}

function useReloadDeadline(ws: Workspace, reading: Reading, env: Ports['env']) {
  const expire = ws.call.expireReload;
  const waiting = ws.state.status === 'reload_resume';
  const { call, stale, observedAt } = reading;
  const ended = !stale && call === null;
  const remaining = call?.reloadRemainingMs;
  useEffect(() => {
    if (!waiting || !expire || observedAt === undefined) return;
    if (ended) return expire();
    if (remaining === undefined) return;
    const delay = observedAt + remaining - Date.now();
    return delay <= 0 ? expire() : env.later(expire, delay);
  }, [waiting, expire, observedAt, ended, remaining, env]);
}

/** The workspace always follows the visible area, so an open phone keyboard never pushes the page. */
function useFittedWorkspace() {
  const workspace = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => (workspace.current ? fitVisualViewport(workspace.current) : undefined), []);
  return workspace;
}

function useWorkspaceCall(ports: Ports, authorized: boolean, ws: Workspace) {
  // The audio link can finish before the independent event stream reports the end.
  // Reconcile on local phase changes too, and discard reads from the previous phase.
  const reading = useActiveCall(ports, authorized, ws.callStatusRevision, ws.state.phase);
  const title = useConversation(ports.api, reading.call?.conversationId, authorized);
  return titledCall(reading, ws, title);
}

/** The slim settings line ends a call that this browser holds. */
function hangUpLocal(ws: Workspace, status: Reading, local: boolean) {
  const { call } = status;
  if (!local || !call) return undefined;
  return () => finishCall(call, status, ws, true);
}

/** A hang-up by voice or from the lock screen takes the call bar away as the dock's key does. */
function useHangUpElsewhere(ws: Workspace, reading: Reading) {
  const hungUp = ws.state.phase === 'idle' && ['ended', 'call_ended'].includes(ws.state.status);
  const latest = useRef({ reading, live: ws.live });
  latest.current = { reading, live: ws.live };
  useLayoutEffect(() => {
    const { reading, live } = latest.current;
    if (hungUp && (reading.call?.conversationId ?? live) === live)
      reading.endLocal(reading.call?.id, live);
  }, [hungUp]);
}

function workspaceDock(ws: Workspace, reading: Reading) {
  return dockState(
    {
      calling: ws.calling,
      live: ws.live,
      viewed: ws.viewed,
      ...ws.keys,
      state: ws.state,
    },
    reading,
  );
}

/** Every way to a conversation leaves a view that lies over it. */
function useWayBack(
  { env }: Ports,
  ws: Workspace,
  { inSettings, onCanvas }: { inSettings: boolean; onCanvas: boolean },
) {
  const open = (id: string) => {
    ws.open(id);
    if (inSettings || onCanvas) env.route.home();
  };
  // The call bar's own "Go to call" has to leave the canvas, which settings does not show.
  return { open, dockWs: onCanvas ? { ...ws, open } : ws };
}

/** The call bar, and the same bar with a further key while there is a call. */
function dockViews(
  model: ReturnType<typeof workspaceDock>,
  props: Omit<ComponentProps<typeof CallDock>, 'model' | 'extra'>,
) {
  if (!model) return { dock: <LocalCallEndStatus status={props.status} />, dockWith: undefined };
  const dockWith = (extra: ReactNode) => <CallDock {...props} model={model} extra={extra} />;
  return { dock: dockWith(undefined), dockWith };
}

export function useCallDock({
  ports,
  ws,
  auth,
  inSettings,
  onCanvas,
  costSettingsOpen,
  openCostSettings,
  showTasks,
}: {
  ports: Ports;
  ws: Workspace;
  auth: HomeAuth;
  inSettings: boolean;
  onCanvas: boolean;
  costSettingsOpen: boolean;
  openCostSettings: (path: string) => void;
  showTasks: () => void;
}) {
  const authorized = !ws.signInRequired && (auth === 'signed-in' || auth === 'none');
  const activeCall = useWorkspaceCall(ports, authorized, ws);
  useReloadDeadline(ws, activeCall, ports.env);
  useHangUpElsewhere(ws, activeCall);
  const costs = costWarningNotice(useCostWarnings(ports, authorized && !costSettingsOpen));
  const reported = activeCall.call;
  const fitted = ws.calling || !!reported;
  const workspace = useFittedWorkspace();
  const local = ws.calling && !!reported && reported.conversationId === ws.live;
  const { open, dockWs } = useWayBack(ports, ws, { inSettings, onCanvas });
  const model = workspaceDock(ws, activeCall);
  const requests = model ? waitingRequests(dockWs, model.conversationId, showTasks) : undefined;
  const notice = <CostWarningNotice reading={costs} open={openCostSettings} />;
  const bars = dockViews(model, { requests, status: activeCall, ws: dockWs, env: ports.env });
  const fullscreen = useFullscreenCall({
    model,
    status: activeCall,
    ws,
    env: ports.env,
    end: () => finishCall(reported, activeCall, ws, model?.local ?? false),
  });
  return {
    /** Above the page content, and on the settings pages. */
    notice,
    /** Settings has no dock, so it keeps a slim line for the call. */
    settingsStatus: (
      <>
        <ActiveCall
          env={ports.env}
          status={activeCall}
          local={local}
          viewed={ws.viewed}
          hangUpLocal={hangUpLocal(ws, activeCall, local)}
          open={open}
        />
        <LocalCallEndStatus status={activeCall} />
        {notice}
      </>
    ),
    finishLocal: () => finishCall(null, activeCall, ws, true),
    ...bars,
    ...fullscreen,
    /** The call under a text that covers the phone, and a request of a call elsewhere. */
    sheet: {
      callBar: model && (
        <ArtifactCallBar model={model} status={activeCall} ws={ws} env={ports.env} />
      ),
      callRequest: model?.elsewhere ? requests : undefined,
    },
    /** The call time for the header. */
    clock: model && <CallClock model={model} status={activeCall} env={ports.env} />,
    displayedCall: activeCall.stale ? null : reported,
    fitted,
    workspace,
    activeConversation: reported?.conversationId,
  };
}
