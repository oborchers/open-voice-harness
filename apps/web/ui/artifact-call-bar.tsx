import { Mic, MicOff, PhoneOff, Play } from 'lucide-react';
import type { BrowserEnv } from '../platform/browser';
import type { useActiveCall } from './active-call';
import { Button, IconButton } from './button';
import { CallClock, finishCall } from './call-dock';
import { cn } from './cn';
import type { DockModel } from './dock-state';
import type { Workspace } from './workspace';

interface BarProps {
  model: DockModel;
  status: ReturnType<typeof useActiveCall>;
  ws: Workspace;
  env: BrowserEnv;
}

/**
 * The few words next to the call time. A live call that needs nothing shows none. Sound off is
 * named, because its key is not here.
 */
function words(model: DockModel): string | undefined {
  const { phase, call, elsewhere, warn, soundOff, label, ending } = model;
  if (warn) return label;
  if (ending || phase === 'connecting') return undefined;
  if (phase === 'remote') return call?.device ?? 'Elsewhere';
  if (elsewhere) return 'Another conversation';
  if (phase === 'limited') return label;
  return soundOff ? 'Sound off' : undefined;
}

/** The time, what is wrong, and what the call asks for. */
function BarState({ model, status, ws, env }: BarProps) {
  // Only the browser that holds the call hears from its provider.
  const { local: held } = model;
  const warning = held ? (ws.state.idleWarning ?? ws.state.providerWarning) : undefined;
  const text = warning ?? words(model);
  const warn = model.warn || warning !== undefined;
  return (
    <div className="flex min-w-0 flex-1 items-center justify-center gap-x-2 text-sm">
      <i aria-hidden="true" className={cn('call-dock-dot', warn && 'is-warn')} />
      <span className="-mx-2 shrink-0">
        <CallClock model={model} status={status} env={env} />
      </span>
      <span role="status" className={cn('line-clamp-2 min-w-0 leading-tight', warn && 'text-warn')}>
        {text}
      </span>
      {held && ws.state.idleWarning && (
        <Button size="sm" onClick={ws.call.keepCall}>
          Continue
        </Button>
      )}
    </div>
  );
}

/**
 * The call under a text or file that covers the phone: the microphone, the hang-up and as
 * little else as the call needs.
 */
export function ArtifactCallBar(props: BarProps) {
  const { model, status, ws } = props;
  const { muted, call } = model;
  return (
    <section aria-label="Current call" className="shrink-0 border-t border-line px-3 py-1">
      <div className="mx-auto flex max-w-3xl items-center gap-2">
        <IconButton
          label={muted ? 'Unmute microphone' : 'Mute microphone'}
          aria-pressed={muted}
          className={muted ? 'bg-ink text-bg' : 'bg-soft text-ink'}
          disabled={!model.canMute}
          onClick={ws.toggleMute}
        >
          {muted ? (
            <MicOff className="size-5" aria-hidden="true" />
          ) : (
            <Mic className="size-5" aria-hidden="true" />
          )}
        </IconButton>
        <BarState {...props} />
        {model.audio !== 'ok' && (
          <IconButton label="Resume audio" variant="outline" onClick={ws.call.resumeAudio}>
            <Play className="size-5 text-warn" aria-hidden="true" />
          </IconButton>
        )}
        <Button
          variant="danger"
          aria-label="End call"
          className="w-16 px-0"
          disabled={!model.canEnd}
          onClick={() => finishCall(call, status, ws, model.local)}
        >
          <PhoneOff className="size-5" aria-hidden="true" />
        </Button>
      </div>
      {call !== null && status.failedEnd === call.id && (
        <p role="alert" className="pt-1 text-center text-sm text-warn">
          Could not confirm that the call ended. Check the call status and try again.
        </p>
      )}
    </section>
  );
}
