import { Ellipsis, Mic, MicOff, PhoneOff, Play, Square, Volume2, VolumeX } from 'lucide-react';
import type { ComponentProps, ElementType, ReactNode } from 'react';
import type { BrowserEnv } from '../platform/browser';
import { CallElapsed, clockDuration, useElapsedSeconds } from './active-call';
import type { DisplayedCall, useActiveCall } from './active-call';
import { Button } from './button';
import { cn } from './cn';
import type { DockModel } from './dock-state';
import type { Workspace } from './workspace';

type Reading = ReturnType<typeof useActiveCall>;

/** The local path reports the final playback position before it closes the audio link. */
export function finishCall(
  call: DisplayedCall | null,
  status: Reading,
  ws: Workspace,
  local: boolean,
) {
  if (!call || (local && ws.state.status === 'reload_resume')) ws.call.finish();
  else if (
    local &&
    call.state !== 'disconnected' &&
    ws.state.phase !== 'reconnecting' &&
    ws.state.status !== 'reconnecting'
  )
    ws.call.finish();
  else void status.finish(call.id);
}

type KeyProps = Omit<ComponentProps<'button'>, 'children'> & {
  label: string;
  text: string;
  icon: ElementType<{ className?: string; 'aria-hidden'?: boolean | 'true' }>;
  tone?: 'off' | 'ask' | 'end';
};

/** A large round key with a word under it. The word is hidden where there is no room. */
function DockKey({ label, text, icon: Icon, tone, className, ...props }: KeyProps) {
  return (
    <button
      type="button"
      aria-label={label}
      className={cn('call-dock-key', tone && `is-${tone}`, className)}
      {...props}
    >
      <span className="call-dock-disc">
        <Icon className="size-6" aria-hidden="true" />
      </span>
      <span className="call-dock-cap">{text}</span>
    </button>
  );
}

function DockStatus({
  model,
  status,
  env,
  reloading,
}: {
  model: DockModel;
  status: Reading;
  env: BrowserEnv;
  reloading: boolean;
}) {
  const { call, label, note, warn, local } = model;
  return (
    <div className="call-dock-status">
      <i
        aria-hidden="true"
        className={cn(
          'call-dock-dot',
          warn && 'is-warn',
          model.phase === 'connecting' && 'is-wait',
        )}
      />
      <span role="status" className="call-dock-label">
        {label}
      </span>
      {note && <span className="text-muted">{note}</span>}
      {reloading ? (
        <ReloadCountdown env={env} status={status} />
      ) : (
        call && <CallElapsed env={env} reading={status} seconds={call.durationSeconds} />
      )}
      {call && !local && <span className="text-muted">{call.device ?? 'Elsewhere'}</span>}
    </div>
  );
}

function ReloadCountdown({ env, status }: { env: BrowserEnv; status: Reading }) {
  const remaining = status.call?.reloadRemainingMs;
  const elapsed = useElapsedSeconds(env, remaining === undefined ? undefined : status.observedAt);
  if (remaining === undefined) return null;
  const seconds = Math.max(0, Math.ceil(remaining / 1000) - elapsed);
  return (
    <span
      role="timer"
      aria-label="Time left to resume"
      className="shrink-0 whitespace-nowrap text-muted tabular-nums"
    >
      {clockDuration(seconds)} left
    </span>
  );
}

function CallKeys({ model, ws }: { model: DockModel; ws: Workspace }) {
  const { muted, soundOff, audio } = model;
  const live = model.phase === 'live';
  const resume = audio !== 'ok';
  return (
    <>
      {live && (
        <DockKey
          label={muted ? 'Unmute microphone' : 'Mute microphone'}
          text={muted ? 'Unmute' : 'Mute'}
          icon={muted ? MicOff : Mic}
          aria-pressed={muted}
          {...(muted ? { tone: 'off' as const } : {})}
          onClick={ws.toggleMute}
        />
      )}
      {live && (
        <DockKey
          label={soundOff ? 'Turn sound on' : 'Turn sound off'}
          text={soundOff ? 'Sound off' : 'Sound'}
          icon={soundOff ? VolumeX : Volume2}
          aria-pressed={soundOff}
          {...(soundOff ? { tone: 'off' as const } : {})}
          onClick={ws.toggleSound}
        />
      )}
      {resume && (
        <DockKey
          label="Resume audio"
          text="Resume"
          icon={Play}
          tone="ask"
          onClick={ws.call.resumeAudio}
        />
      )}
    </>
  );
}

function Controls({
  model,
  ws,
  details,
  end,
}: {
  model: DockModel;
  ws: Workspace;
  details: ((trigger: ReactNode) => ReactNode) | undefined;
  end: () => void;
}) {
  const connecting = model.phase === 'connecting';
  const { ending } = model;
  return (
    <div role="group" aria-label="Call controls" className="call-dock-keys">
      <div className="call-dock-main">
        <CallKeys model={model} ws={ws} />
        {details?.(<DockKey label="More" text="More" icon={Ellipsis} />)}
      </div>
      <DockKey
        label={connecting ? 'Cancel' : 'End call'}
        text={ending ? 'Ending…' : connecting ? 'Cancel' : 'End'}
        icon={PhoneOff}
        tone="end"
        disabled={!model.canEnd}
        onClick={end}
      />
    </div>
  );
}

/**
 * The call buttons, under the history. They stay in one place whichever conversation is open
 * and whichever device holds the call.
 */
export function CallDock({
  model,
  status,
  ws,
  env,
  details,
  requests,
}: {
  model: DockModel;
  status: Reading;
  ws: Workspace;
  env: BrowserEnv;
  /** The time and cost of the call's conversation, opened from a trigger. */
  details: ((trigger: ReactNode) => ReactNode) | undefined;
  /** Opens the requests that wait in the call's conversation, from a view that does not show them. */
  requests: { label: string; open: () => void } | undefined;
}) {
  const { call, elsewhere, conversationId } = model;
  const failed = call !== null && status.failedEnd === call.id;
  return (
    <section aria-label="Current call" className="call-dock" data-phase={model.phase}>
      <div className="call-dock-inner">
        <div className="call-dock-line">
          <DockStatus
            model={model}
            status={status}
            env={env}
            reloading={model.local && ws.state.status === 'reload_resume'}
          />
          {model.speaking && (
            <Button
              className="call-dock-stop"
              aria-label="Interrupt"
              onClick={() => ws.call.stopPlayback()}
            >
              <Square className="size-4" aria-hidden="true" />
              <span>Interrupt</span>
            </Button>
          )}
        </div>
        {elsewhere && conversationId && (
          <p className="call-dock-where">
            <span>Your call is in another conversation</span>
            <Button onClick={() => ws.open(conversationId)}>Go to call</Button>
            {requests && <Button onClick={requests.open}>{requests.label}</Button>}
          </p>
        )}
        <Controls
          model={model}
          ws={ws}
          details={details}
          end={() => finishCall(call, status, ws, model.local)}
        />
      </div>
      {failed && (
        <p role="alert" className="call-dock-alert">
          Could not confirm that the call ended. Check the call status and try again.
        </p>
      )}
    </section>
  );
}
