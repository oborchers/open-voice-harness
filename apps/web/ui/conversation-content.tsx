import { ShieldQuestion } from 'lucide-react';
import { useState } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import { touchQuery } from '../platform/browser';
import { endNotice } from '../state/call';
import type { Answer } from './approval-card';
import { ArtifactLayer } from './artifact-layer';
import { Button } from './button';
import { Composer } from './composer';
import { ConversationHead } from './conversation-head';
import { ConversationUnavailable } from './conversation-unavailable';
import { signInPath } from '../platform/network';
import { DockStack } from './dock-stack';
import { DropZone } from './drop-zone';
import { Home, type HomeAuth } from './home';
import { useMedia } from './hooks';
import type { Ports } from './hooks';
import { type LivePreferences } from './live-preferences';
import { FollowCallEnd, Thread } from './thread';
import { UpdateNotice } from './update-notice';
import { useInput } from './use-input';
import type { Workspace } from './workspace';
import { rareActions, type Panels } from './workspace-panels';

function TranscriptFooter({
  ws,
  panels,
  ended,
  inCall,
}: {
  ws: Workspace;
  panels: Panels;
  ended: string | undefined;
  inCall: boolean;
}) {
  const first = ws.board.loose[0] ?? ws.board.tasks.flatMap((task) => task.approvals)[0];
  const unread = ws.historyFailed && !ws.items.length && !ws.destination?.unavailable;
  return (
    <>
      <FollowCallEnd inCall={inCall} calling={ws.calling} />
      {unread && (
        <Button className="self-center" onClick={ws.retryHistory}>
          Try again
        </Button>
      )}
      {ended && ws.viewed === ws.live && (
        <p role="status" className="text-sm text-muted">
          {ended}
        </p>
      )}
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
  ports,
  auth,
  input,
  attach,
  dock,
  reported,
  covered,
}: {
  ws: Workspace;
  ports: Ports;
  auth: HomeAuth;
  input: ComponentProps<typeof Home>['input'];
  attach: ComponentProps<typeof DropZone>['add'];
  dock: ReactNode;
  reported: boolean;
  covered: boolean;
}) {
  const connecting =
    ws.state.phase === 'starting' || (ws.state.phase === 'reconnecting' && ws.awaitingCall);
  const busy = ws.calling || reported;
  const signedIn = auth === 'signed-in' || auth === 'none';
  return (
    <DropZone add={busy ? undefined : attach}>
      {!busy && !connecting && signedIn && <UpdateNotice ports={ports} />}
      <Home
        auth={auth}
        input={input}
        notice={ws.notice}
        connecting={connecting}
        busy={busy}
        start={() => ws.start()}
        covered={covered}
      />
      <DockStack>{dock}</DockStack>
    </DropZone>
  );
}

export function callInView(ws: Workspace, activeConversation: string | undefined) {
  const { calling, viewed, live, state } = ws;
  const here = calling && (viewed === live || state.phase === 'starting');
  return {
    here,
    writable:
      !ws.destination?.unavailable &&
      (here || (!calling && (!activeConversation || viewed === activeConversation))),
  };
}

/**
 * What the input row of the conversation in view works with. It lives above the views, so the
 * quiet page costs no draft and the canvas writes into the same one.
 */
export function useMessageInput({
  ports,
  ws,
  answer,
  panels,
  auth,
  livePreferences,
}: Pick<ContentProps, 'ports' | 'ws' | 'answer' | 'panels' | 'auth' | 'livePreferences'>) {
  const { draft, attach, asked, sendGuard } = useInput(ports, ws, answer);
  const input = {
    draft,
    sendGuard,
    actions: rareActions(panels, Boolean(auth && auth !== 'signed-out' && !ws.signInRequired)),
    ...(asked ? { asked } : {}),
    touch: useMedia(ports, touchQuery),
    later: ports.env.later,
    livePreferences,
  };
  return { input, attach };
}
export type MessageInput = ReturnType<typeof useMessageInput>;

/** The conversation in view, or a quiet page when it cannot be shown. */
export function Content(props: ContentProps & MessageInput) {
  const { ws, ports, setupPanel } = props;
  const { route } = ports.env;
  if (!setupPanel && ((ws.unavailable && !ws.target) || ws.signInNeeded))
    return (
      <DropZone add={undefined}>
        <ConversationUnavailable
          start={ws.home}
          {...(ws.signInNeeded ? { signIn: () => route.navigate(signInPath(route.path())) } : {})}
        />
        <DockStack>{props.dock}</DockStack>
      </DropZone>
    );
  return <ConversationContent {...props} />;
}

/** Stops the typed reply that runs in the conversation in view, if one does. */
export function useStopMessage({ api }: Ports, { viewed, currentTyped }: Workspace) {
  const [stopError, setStopError] = useState<string>();
  const stopMessage =
    viewed && currentTyped
      ? () => {
          setStopError(undefined);
          void api.cancelMessage(viewed, currentTyped.id).catch(() => {
            setStopError('The message could not be stopped. Try again.');
          });
        }
      : undefined;
  return { stopError, stopMessage };
}

function ConversationContent({
  ws,
  panels,
  ports,
  auth,
  activeConversation,
  setupPanel,
  dock,
  input,
  attach,
  textCovered,
  covered,
}: ContentProps & MessageInput) {
  const { state, call, viewed } = ws;
  const { here, writable } = callInView(ws, activeConversation);
  const { stopError, stopMessage } = useStopMessage(ports, ws);
  if (setupPanel) return setupPanel;
  const warning = <CallWarning state={state} keepCall={call.keepCall} />;
  if (!viewed)
    return (
      <>
        {warning}
        <HomeContent
          {...{ ws, ports, auth, input, attach, dock, covered }}
          reported={activeConversation !== undefined}
        />
      </>
    );
  const expired = state.status === 'resume_expired' ? endNotice(state) : undefined;
  const notice = stopError ?? (ws.notice === expired ? undefined : ws.notice);
  return (
    <DropZone add={writable ? attach : undefined}>
      {warning}
      {notice && (
        <p role="alert" className="px-4 py-1 text-center text-sm text-warn">
          {notice}
        </p>
      )}
      <ArtifactLayer ports={ports} ws={ws} panels={panels} hidden={textCovered}>
        <Thread
          key={viewed}
          ports={ports}
          files={ws.files}
          items={ws.items}
          destination={ws.destination}
          openingResult={ws.target !== undefined}
          inCall={here}
          playing={state.playing === true}
          sentCount={ws.sentCount}
          openQuestions={ws.openQuestions}
          edges={ws.edges}
          empty={emptyText(ws, here)}
          footer={<TranscriptFooter ws={ws} panels={panels} ended={expired} inCall={here} />}
          head={<ConversationHead ws={ws} />}
        />
      </ArtifactLayer>
      <DockStack>
        {writable && !covered && (
          <Composer
            {...input}
            inCall={here}
            {...(stopMessage ? { stopMessage } : {})}
            {...(!activeConversation ? { start: () => ws.resume(viewed) } : {})}
          />
        )}
        {dock}
      </DockStack>
    </DropZone>
  );
}
export function CallWarning({
  state,
  keepCall,
}: {
  state: Workspace['state'];
  keepCall: (() => void) | undefined;
}) {
  const message = state.idleWarning ?? state.providerWarning;
  const ended = state.phase === 'idle' && ['ended', 'call_ended'].includes(state.status);
  return (
    <>
      {/* A normal end shows no line. A screen reader still hears it. */}
      <p role="status" className="sr-only">
        {ended ? 'Call ended' : ''}
      </p>
      {message && (
        <div className="flex items-center justify-center gap-2 px-4 py-1 text-sm text-warn">
          <p role="status">{message}</p>
          {state.idleWarning && <Button onClick={keepCall}>Continue</Button>}
        </div>
      )}
    </>
  );
}
export interface ContentProps {
  /** The full screen call or settings lie over the conversation. */
  textCovered: boolean;
  auth: HomeAuth;
  ws: Workspace;
  panels: Panels;
  ports: Ports;
  answer: Answer | undefined;
  livePreferences: LivePreferences;
  activeConversation: string | undefined;
  setupPanel: ReactNode;
  /** The call buttons, kept next to the field whichever view is open. */
  dock: ReactNode;
  /** The canvas lies over the conversation and holds the one input row. */
  covered: boolean;
}
function emptyText(ws: Workspace, here: boolean): string {
  if (ws.destination?.unavailable)
    return {
      inbox: 'This inbox source is no longer available.',
      files: 'This message is no longer available.',
      search: 'This search result is no longer available.',
    }[ws.target?.from ?? 'search'];
  if (ws.historyFailed) return 'This conversation could not be loaded.';
  if (ws.loading) return 'Loading';
  return here ? 'Speak after the tone.' : 'Nothing here yet.';
}
