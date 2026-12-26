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
}: {
  ws: Workspace;
  ports: Ports;
  auth: HomeAuth;
  input: ComponentProps<typeof Home>['input'];
  attach: ComponentProps<typeof DropZone>['add'];
  dock: ReactNode;
  reported: boolean;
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
      />
      <DockStack>{dock}</DockStack>
    </DropZone>
  );
}

function callInView(ws: Workspace, activeConversation: string | undefined) {
  const { calling, viewed, live, state } = ws;
  const here = calling && (viewed === live || state.phase === 'starting');
  return {
    here,
    writable:
      !ws.destination?.unavailable &&
      (here || (!calling && (!activeConversation || viewed === activeConversation))),
  };
}

/** The conversation in view, or a quiet page when it cannot be shown. */
export function Content(props: ContentProps) {
  const { ws, ports, answer, livePreferences, setupPanel, panels, auth } = props;
  const { route } = ports.env;
  // Every conversation's draft lives here, so the quiet page costs none of them.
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
  return <ConversationContent {...props} input={input} attach={attach} />;
}

/** A text read on a phone during a call gets the room of the field, unless the field is in use. */
function phoneReading(
  ws: Workspace,
  calling: boolean,
  { draft, asked }: ComponentProps<typeof Home>['input'],
) {
  const reading = calling && ws.artifact.open !== undefined;
  const { text, files, lost, uncertain } = draft;
  const unsent = text !== '' || files.length > 0 || lost.length > 0 || uncertain;
  // The field also carries the only way to stop a typed answer.
  const inUse = unsent || asked !== undefined || ws.currentTyped !== undefined;
  return { reading, field: !reading || inUse };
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
}: ContentProps & {
  input: ComponentProps<typeof Home>['input'];
  attach: ComponentProps<typeof DropZone>['add'];
}) {
  const { state, call, viewed, currentTyped } = ws;
  const { here, writable } = callInView(ws, activeConversation);
  const [stopError, setStopError] = useState<string>();
  const stopMessage = () => {
    if (!viewed || !currentTyped) return;
    setStopError(undefined);
    void ports.api.cancelMessage(viewed, currentTyped.id).catch(() => {
      setStopError('The message could not be stopped. Try again.');
    });
  };
  if (setupPanel) return setupPanel;
  const warning = <CallWarning state={state} keepCall={call.keepCall} />;
  if (!viewed)
    return (
      <>
        {warning}
        <HomeContent
          {...{ ws, ports, auth, input, attach, dock }}
          reported={activeConversation !== undefined}
        />
      </>
    );
  const { reading, field } = phoneReading(ws, panels.sheet && here, input);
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
      <DockStack reading={reading}>
        {writable && field && (
          <Composer
            {...input}
            inCall={here}
            {...(currentTyped ? { stopMessage } : {})}
            {...(!activeConversation ? { start: () => ws.resume(viewed) } : {})}
          />
        )}
        {dock}
      </DockStack>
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
