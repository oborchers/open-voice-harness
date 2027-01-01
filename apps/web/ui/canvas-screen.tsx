import { ShieldQuestion } from 'lucide-react';
import { AudioRecovery } from './device-options';
import { requestInView } from './artifact-sheet';
import { Button } from './button';
import { CanvasView } from './canvas/canvas-view';
import type { Answers } from './canvas/use-decisions';
import { Composer } from './composer';
import { ConnectionLine } from './connection-line';
import { CallWarning, callInView, useStopMessage, type MessageInput } from './conversation-content';
import type { Ports } from './hooks';
import type { useCallDock } from './use-call-dock';
import type { Workspace } from './workspace';
import type { Panels } from './workspace-panels';

export interface CanvasScreenProps {
  ports: Ports;
  ws: Workspace;
  panels: Panels;
  answers: Answers;
  signedIn: boolean;
  callView: ReturnType<typeof useCallDock>;
  message: MessageInput;
  leave: () => void;
}

/** The input row of the conversation in view, and the way to start a call with it. */
function useBar(
  { ws, message, callView, leave }: CanvasScreenProps,
  stopMessage: (() => void) | undefined,
) {
  const { here, writable } = callInView(ws, callView.activeConversation);
  const { viewed, currentTyped } = ws;
  const idle = !callView.activeConversation && !ws.calling;
  const start = idle && writable ? () => (viewed ? ws.resume(viewed) : ws.start()) : undefined;
  // Tasks and the inbox open beside the conversation, so their entries lead back to it first.
  const actions = message.input.actions.map((action) => ({
    ...action,
    run: () => {
      leave();
      action.run();
    },
  }));
  const composer = writable ? (
    <Composer
      {...message.input}
      actions={actions}
      inCall={here}
      {...(stopMessage ? { stopMessage } : {})}
      {...(start ? { start } : {})}
    />
  ) : null;
  return {
    dock: callView.dockWith,
    composer,
    start: currentTyped ? undefined : start,
  };
}

/** What must not wait stays in sight: the connection, the call and an open request. */
function CanvasStatus({
  ws,
  panels,
  callView,
  leave,
  stopError,
}: CanvasScreenProps & { stopError: string | undefined }) {
  const request = requestInView(ws, panels);
  return (
    <>
      {stopError && (
        <p role="alert" className="px-4 py-1 text-center text-sm text-warn">
          {stopError}
        </p>
      )}
      <ConnectionLine ws={ws} />
      {callView.notice}
      <AudioRecovery state={ws.state} resume={ws.call.resumeAudio} />
      <CallWarning state={ws.state} keepCall={ws.call.keepCall} />
      {request && (
        <Button
          variant="ghost"
          className="self-center text-warn"
          onClick={() => {
            leave();
            request.open();
          }}
        >
          <ShieldQuestion className="size-4" aria-hidden="true" /> {request.label}
        </Button>
      )}
    </>
  );
}

/** The canvas with everything it shares with the conversation underneath. */
export function CanvasScreen(props: CanvasScreenProps) {
  const { ports, ws, panels, answers, signedIn, callView, leave } = props;
  const { stopError, stopMessage } = useStopMessage(ports, ws);
  const bar = useBar(props, stopMessage);
  return (
    <CanvasView
      ports={ports}
      answers={answers}
      narrow={panels.narrow}
      signedIn={signedIn}
      inCall={ws.calling}
      leave={leave}
      status={<CanvasStatus {...props} stopError={stopError} />}
      bar={bar}
      callBar={callView.sheet.callBar}
    />
  );
}
