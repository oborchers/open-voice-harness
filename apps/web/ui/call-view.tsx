import { History, Mic, MicOff, PhoneOff, Square, Volume2 } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import type { BrowserEnv } from '../platform/browser';
import { fitVisualViewport } from '../platform/visual-viewport';
import { callLabel, endNotice } from '../state/call';
import type { Board } from '../state/tasks';
import { ActiveCall, CallElapsed, displayedCallLabel, useActiveCall } from './active-call';
import type { DisplayedCall } from './active-call';
import { ApprovalCard, type Answer } from './approval-card';
import { Button } from './button';
import { ConversationDetails } from './conversation-usage';
import { CostWarningNotice, costWarningNotice, useCostWarnings } from './cost-warnings';
import { AudioRecovery } from './device-options';
import type { HomeAuth } from './home';
import type { Ports } from './hooks';
import { displayTitle } from './title';
import type { Workspace } from './workspace';

interface CallViewTarget {
  call: DisplayedCall;
  onThisDevice: boolean;
}

type Reading = ReturnType<typeof useActiveCall>;

export function useCallView({
  ports,
  ws,
  auth,
  inSettings,
  answer,
  answerNotice,
  costSettingsOpen,
  openCostSettings,
}: {
  ports: Ports;
  ws: Workspace;
  auth: HomeAuth;
  inSettings: boolean;
  answer: Answer | undefined;
  answerNotice: ReactNode;
  costSettingsOpen: boolean;
  openCostSettings: (path: string) => void;
}) {
  const authorized = !ws.signInRequired && (auth === 'signed-in' || auth === 'none');
  const activeCall = titledCall(useActiveCall(ports, authorized, ws.callStatusRevision), ws);
  const costs = costWarningNotice(useCostWarnings(ports, authorized && !costSettingsOpen));
  const [screen, setScreen] = useState<{ target: CallViewTarget; shown: boolean }>();
  const reported = activeCall.call;
  const fitted = ws.calling || !!reported;
  const workspace = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (fitted && workspace.current) return fitVisualViewport(workspace.current);
  }, [fitted]);
  const local = ws.calling && !!reported && reported.conversationId === ws.live;
  const open = (id: string) => {
    if (inSettings) ports.env.route.home();
    ws.open(id);
  };
  const openCallView = reported
    ? () => {
        open(reported.conversationId);
        setScreen({ target: { call: reported, onThisDevice: local }, shown: true });
      }
    : undefined;
  return {
    callStatus: (
      <>
        <ActiveCall
          env={ports.env}
          status={activeCall}
          local={local}
          viewed={ws.viewed}
          openCallView={openCallView}
          hangUpLocal={local ? localHangUp(reported, activeCall, ws) : undefined}
          open={open}
          details={usageDetails(ports, ws, authorized, reported)}
        />
        <CostWarningNotice reading={costs} open={openCostSettings} />
      </>
    ),
    displayedCall: activeCall.stale ? null : reported,
    fitted,
    workspace,
    activeConversation: reported?.conversationId,
    callScreen: authorized && screen && !(activeCall.stale && !reported) && (
      <CallView
        key={screen.target.call.id}
        {...screen}
        status={activeCall}
        ws={ws}
        answer={answer}
        answerNotice={answerNotice}
        costs={costs}
        env={ports.env}
        close={() => setScreen({ ...screen, shown: false })}
      />
    ),
  };
}

/** The call bar offers the time and cost of the conversation its call belongs to. */
function usageDetails(
  ports: Ports,
  ws: Workspace,
  authorized: boolean,
  call: DisplayedCall | null,
) {
  if (!authorized || !ws.viewed || call?.conversationId !== ws.viewed) return undefined;
  return (
    <ConversationDetails
      key={`usage:${ws.viewed}`}
      compact
      ports={ports}
      id={ws.viewed}
      calling
      revision={ws.callStatusRevision}
    />
  );
}

function localHangUp(call: DisplayedCall, status: Reading, ws: Workspace) {
  return {
    finish: () => finishCall(call, status, ws, true),
    ending: ws.state.phase === 'ending',
  };
}

function titledCall(reading: Reading, ws: Workspace): Reading {
  const title = reading.call && ws.titleOf(reading.call.conversationId);
  return reading.call && title
    ? {
        ...reading,
        call: { ...reading.call, title: title.title, titleSource: title.titleSource! },
      }
    : reading;
}

function callViewState(target: CallViewTarget, status: Reading, ws: Workspace) {
  const call = status.call?.id === target.call.id ? status.call : null;
  const ended = !call && !status.stale && status.observedAt !== undefined;
  const onThisDevice =
    !!call && target.onThisDevice && ws.calling && ws.live === call.conversationId;
  const ending = status.ending || (onThisDevice && ws.state.phase === 'ending');
  const connected =
    onThisDevice && ws.state.phase === 'active' && ws.state.status !== 'reconnecting';
  return { call, ended, onThisDevice, ending, connected };
}

function localLabel(ws: Workspace, connected: boolean) {
  if (ws.state.audioInterrupted) return 'Audio paused';
  if (connected && ws.state.playing) return 'Assistant speaking';
  if (connected && ws.muted) return 'Microphone muted';
  return callLabel(ws.state);
}

function statusLabel(view: ReturnType<typeof callViewState>, status: Reading, ws: Workspace) {
  if (view.ending) return 'Ending call';
  if (view.ended) return 'Call ended';
  if (view.onThisDevice) return localLabel(ws, view.connected);
  return view.call && !status.stale
    ? displayedCallLabel[view.call.state]
    : 'Call status unavailable';
}

function finishCall(call: DisplayedCall, status: Reading, ws: Workspace, local: boolean) {
  // The local path reports the final playback position before closing the audio link.
  if (
    local &&
    call.state !== 'disconnected' &&
    ws.state.phase !== 'reconnecting' &&
    ws.state.status !== 'reconnecting'
  )
    ws.call.finish();
  else void status.finish(call.id);
}

function CallAction({ className, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button
      {...props}
      className={`h-auto min-h-14 min-w-0 flex-col gap-1 rounded-xl px-1 py-1.5 text-xs ${className ?? ''}`}
    />
  );
}

function CallActions({
  view,
  status,
  ws,
  close,
}: {
  view: ReturnType<typeof callViewState>;
  status: Reading;
  ws: Workspace;
  close: () => void;
}) {
  const { call, connected, ended, ending, onThisDevice } = view;
  const MuteIcon = ws.muted ? MicOff : Mic;
  return (
    <footer className="shrink-0 border-t border-line bg-raise pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      <div className="call-view-insets mx-auto flex max-w-sm justify-center gap-1.5">
        <CallAction className="flex-1" variant="ghost" onClick={close}>
          <History className="size-5" aria-hidden="true" />
          History
        </CallAction>
        {onThisDevice && (
          <>
            <CallAction
              className={ws.muted ? 'flex-1 border-warn bg-soft text-warn' : 'flex-1'}
              aria-label={ws.muted ? 'Unmute microphone' : 'Mute microphone'}
              aria-pressed={ws.muted}
              disabled={!connected}
              onClick={ws.toggleMute}
            >
              <MuteIcon className="size-5" aria-hidden="true" />
              {ws.muted ? 'Unmute' : 'Mute'}
            </CallAction>
            <CallAction
              className="flex-1"
              disabled={!connected}
              onClick={() => ws.call.stopPlayback()}
            >
              <Square className="size-5" aria-hidden="true" />
              Interrupt
            </CallAction>
          </>
        )}
        {!ended && (
          <CallAction
            className="flex-1"
            variant="danger"
            disabled={ending || !call || (!onThisDevice && status.stale)}
            onClick={() => call && finishCall(call, status, ws, onThisDevice)}
          >
            <PhoneOff className="size-5" aria-hidden="true" />
            End call
          </CallAction>
        )}
      </div>
    </footer>
  );
}

function CallRequests({ board, answer }: { board: Board; answer: Answer | undefined }) {
  const requests = [
    ...board.loose.map((approval) => ({
      approval,
      target: 'this conversation',
      sender: approval.source,
    })),
    ...board.tasks.flatMap((task) =>
      task.approvals.map((approval) => ({ approval, target: task.title, sender: task.agent })),
    ),
  ];
  if (!requests.length) return null;
  return (
    <section aria-label="Open requests" className="mt-5 space-y-3">
      <h2 className="text-sm font-semibold">Open requests</h2>
      {requests.map(({ approval, target, sender }) => (
        <article className="space-y-1.5" key={approval.id}>
          <p className="text-sm wrap-anywhere text-muted">
            From {sender || 'an agent'} <span aria-hidden="true">·</span> For {target}
          </p>
          <ApprovalCard approval={approval} {...(answer ? { answer } : {})} />
        </article>
      ))}
    </section>
  );
}

function CallViewNotices({
  view,
  ws,
  failed,
}: {
  view: ReturnType<typeof callViewState>;
  ws: Workspace;
  failed: boolean;
}) {
  const { state, call } = ws;
  const warning = view.onThisDevice ? (state.idleWarning ?? state.providerWarning) : undefined;
  const notice = view.ended ? endNotice(state) : undefined;
  return (
    <>
      {view.onThisDevice && <AudioRecovery state={state} resume={call.resumeAudio} />}
      {warning && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-warn">
          <p role="status" className="wrap-anywhere">
            {warning}
          </p>
          {state.idleWarning && <Button onClick={call.keepCall}>Continue</Button>}
        </div>
      )}
      {notice && <p className="text-sm text-warn">{notice}</p>}
      {failed && (
        <p role="alert" className="text-sm text-warn">
          Could not confirm that the call ended. Check the call status and try again.
        </p>
      )}
    </>
  );
}

function CallViewStatus({
  view,
  status,
  ws,
  env,
}: {
  view: ReturnType<typeof callViewState>;
  status: Reading;
  ws: Workspace;
  env: BrowserEnv;
}) {
  const { call, onThisDevice } = view;
  const label = statusLabel(view, status, ws);
  const speaking = label === 'Assistant speaking';
  const Icon = speaking ? Volume2 : ws.muted ? MicOff : Mic;
  return (
    <div className="call-view-status flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
      <div role="status">
        {view.connected && (
          <Icon aria-hidden="true" className="call-view-state-icon mx-auto size-8 hidden" />
        )}
        <p className="call-view-state-label font-medium">{label}</p>
        {speaking && ws.muted && <p className="text-muted">Microphone muted</p>}
      </div>
      {call && <CallElapsed env={env} reading={status} seconds={call.durationSeconds} />}
      {call && !onThisDevice && <p className="text-muted">{call.device ?? 'Another device'}</p>}
    </div>
  );
}

function useCallDialog(shown: boolean) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (!shown) return;
    const element = dialog.current!;
    // Let the browser return focus to the opener and avoid opening the keyboard on entry.
    heading.current!.setAttribute('autofocus', '');
    const unfit = fitVisualViewport(element, () => {
      element.querySelector('textarea:focus')?.scrollIntoView({ block: 'nearest' });
    });
    element.showModal();
    return () => {
      element.close();
      unfit();
    };
  }, [shown]);
  return { dialog, heading };
}

/** A second view of the same workspace and audio client. */
function CallView({
  target,
  status,
  ws,
  answer,
  env,
  close,
  shown,
  answerNotice,
  costs,
}: {
  target: CallViewTarget;
  status: Reading;
  ws: Workspace;
  answer: Answer | undefined;
  env: BrowserEnv;
  close: () => void;
  shown: boolean;
  answerNotice: ReactNode;
  costs: ReturnType<typeof costWarningNotice>;
}) {
  const { dialog, heading } = useCallDialog(shown);
  const view = callViewState(target, status, ws);
  const viewedTitle = ws.viewed === target.call.conversationId ? ws.title : undefined;
  const call = view.call ?? target.call;
  const title =
    ws.titleOf(call.conversationId)?.title ||
    viewedTitle ||
    displayTitle(call.title, call.titleSource);
  const belongsHere = target.call.conversationId === ws.live;
  const spacious =
    view.connected &&
    !ws.selectedBoard.waiting &&
    !ws.state.audioInterrupted &&
    !ws.state.idleWarning &&
    !ws.state.providerWarning &&
    !answerNotice &&
    !costs.visible;
  return (
    <dialog
      ref={dialog}
      aria-label="Call view"
      className="call-view bg-bg text-ink"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
    >
      <div className="flex h-full flex-col">
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <div
            className={`call-view-insets mx-auto max-w-xl space-y-3 pt-[max(1rem,env(safe-area-inset-top))] pb-4 ${spacious ? 'call-view-spacious' : ''}`}
          >
            <h1
              ref={heading}
              tabIndex={-1}
              className="text-base font-semibold wrap-anywhere focus:outline-none"
            >
              {title}
            </h1>
            <CallViewStatus {...{ view, status, ws, env }} />
            <CallViewNotices
              view={view}
              ws={ws}
              failed={!view.ended && status.failedEnd === target.call.id}
            />
            <CostWarningNotice reading={costs} />
            {answerNotice}
            {belongsHere && <CallRequests board={ws.selectedBoard} answer={answer} />}
          </div>
        </div>
        <CallActions view={view} status={status} ws={ws} close={close} />
      </div>
    </dialog>
  );
}
