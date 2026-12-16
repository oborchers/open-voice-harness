import { ArrowUp, Mic, MicOff, Phone, PhoneOff, Square, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { callLabel } from '../state/call';
import type { CallState } from '../state/call';
import { AttachMenu } from './attach-menu';
import { Button, IconButton } from './button';
import { cn } from './cn';
import { DraftFiles } from './draft-files';
import type { LivePreferences } from './live-preferences';
import { TextModelPicker } from './text-model-picker';
import { ReasoningPicker } from './reasoning-picker';
import type { Draft } from './use-draft';

export interface ComposerProps {
  state: CallState;
  /** The agent question that the field currently answers. */
  asked?: { question: string; cancel: () => void };
  inCall: boolean;
  draft: Draft;
  touch: boolean;
  livePreferences?: LivePreferences;
  muted?: boolean;
  toggleMute?: () => void;
  interrupt?: () => void;
  stopMessage?: () => void;
  start?: () => void;
  finish?: () => void;
  /** Placed inside a page instead of docked at its bottom. */
  bare?: boolean;
  /** A start is under way, or a call runs elsewhere. */
  busy?: boolean;
}

/** A second line moves the field onto its own row, above the buttons, until it is empty again. */
function Field({
  draft,
  disabled,
  placeholder,
  sendDisabled,
}: {
  draft: Draft;
  disabled: boolean;
  placeholder: string;
  sendDisabled: boolean;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [wrapped, setWrapped] = useState(false);
  const tall = wrapped && !!draft.text;
  useLayoutEffect(() => {
    const node = field.current!;
    node.style.height = 'auto';
    if (!draft.text) return setWrapped(false);
    node.style.height = `${Math.min(node.scrollHeight, 160)}px`;
    if (node.scrollHeight > 52) setWrapped(true);
  }, [draft.text, tall]);
  return (
    <textarea
      ref={field}
      rows={1}
      aria-label="Message"
      placeholder={placeholder}
      value={draft.text}
      disabled={disabled}
      readOnly={draft.sending}
      onChange={(event) => draft.write(event.target.value)}
      onPaste={(event) => {
        const files = [...event.clipboardData.files];
        if (!files.length) return;
        event.preventDefault();
        draft.add(files);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
        event.preventDefault();
        if (!sendDisabled) draft.send();
      }}
      className={cn(
        'max-h-40 min-h-11 min-w-0 flex-1 resize-none bg-transparent py-2.5 text-base text-ink outline-none placeholder:text-muted disabled:opacity-50',
        tall && 'order-first basis-full pb-0 pl-2.5',
      )}
    />
  );
}

function CallControls({
  state,
  inCall,
  muted,
  toggleMute,
  interrupt,
  start,
  finish,
  busy,
}: ComposerProps) {
  if (!inCall)
    return start ? (
      <Button variant="primary" onClick={start} disabled={busy}>
        <Phone className="size-4" aria-hidden="true" /> Resume conversation
      </Button>
    ) : null;
  const active = state.phase === 'active' && state.status !== 'reconnecting';
  const starting = state.phase === 'starting';
  const reconnecting = state.phase === 'reconnecting' || state.status === 'reconnecting';
  return (
    <>
      {active && (
        <Button onClick={interrupt}>
          <Square className="size-4" aria-hidden="true" /> Interrupt
        </Button>
      )}
      {active && <Mute muted={muted === true} toggle={toggleMute} />}
      {finish && (
        <Button
          variant={starting ? 'outline' : 'danger'}
          size={starting || reconnecting ? 'md' : 'icon'}
          aria-label={starting ? 'Cancel' : 'End call'}
          disabled={state.phase === 'ending'}
          onClick={finish}
        >
          <PhoneOff className="size-4" aria-hidden="true" />
          {starting && 'Cancel'}
          {reconnecting && 'End call'}
        </Button>
      )}
    </>
  );
}

/** One line above the field that says where the typed text will go. */
function Question({ asked }: { asked: NonNullable<ComposerProps['asked']> }) {
  return (
    <div className="mx-auto flex w-full max-w-3xl items-center gap-1 pb-1 pl-4 text-sm text-muted">
      <p className="min-w-0 flex-1 truncate">Agent asks: {asked.question}</p>
      <IconButton label="Cancel answering" size="sm" className="px-2" onClick={asked.cancel}>
        <X className="size-4" />
      </IconButton>
    </div>
  );
}

function placeholder({ asked }: ComposerProps): string {
  return asked ? 'Answer the agent' : 'Message';
}

/** What stands above the row: the call state, a refusal and the question being answered. */
function Status({ state, inCall, muted, draft, asked }: ComposerProps) {
  const label = inCall && !state.audioInterrupted ? callLabel(state) : '';
  const shown =
    muted && inCall && state.phase !== 'reconnecting' && state.status !== 'reconnecting'
      ? 'Microphone muted'
      : label;
  return (
    <>
      {inCall && (
        <p role="status" className="text-center text-sm text-muted">
          {shown}
        </p>
      )}
      {draft.problem && (
        <p role="alert" className="mx-auto max-w-3xl px-2 pb-1 text-sm text-bad">
          {draft.problem}
        </p>
      )}
      {asked && <Question asked={asked} />}
    </>
  );
}

function Mute({ muted, toggle }: { muted: boolean; toggle: (() => void) | undefined }) {
  const Icon = muted ? MicOff : Mic;
  return (
    <Button
      aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
      aria-pressed={muted}
      className={cn(muted && 'border-warn bg-soft text-warn')}
      onClick={toggle}
    >
      <Icon className="size-4" aria-hidden="true" />
      {muted ? 'Unmute' : 'Mute'}
    </Button>
  );
}

function ConversationControls(props: ComposerProps) {
  if (!props.inCall && !props.start && !props.stopMessage) return null;
  return (
    <div
      className="flex flex-wrap justify-center gap-2"
      role="group"
      aria-label="Conversation controls"
    >
      <CallControls {...props} />
      {props.stopMessage && <Button onClick={props.stopMessage}>Stop message</Button>}
    </div>
  );
}

/** The one input row, shared by typing, attaching and the call. */
export function Composer(props: ComposerProps) {
  const typed = props.livePreferences?.settings?.typedInput;
  const direct = props.inCall && typed?.direct === true && !props.draft.files.length;
  const problem = props.asked || direct ? undefined : typed?.problem;
  return (
    <div
      className={cn(
        'space-y-2 text-left',
        props.bare ? 'w-full' : 'shrink-0 px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))]',
      )}
    >
      <Status {...props} />
      {problem && (
        <p role="status" className="mx-auto max-w-3xl px-2 text-sm text-muted">
          {problem}
        </p>
      )}
      <ConversationControls {...props} />
      <div className="mx-auto w-full max-w-3xl rounded-[1.75rem] border border-line bg-raise p-1.5 shadow-sm focus-within:border-muted">
        <MessageEntry composer={props} blocked={!!problem} noAttachments={!!typed?.problem} />
        <TextModelChoice composer={props} direct={direct} />
      </div>
    </div>
  );
}

function MessageEntry({
  composer,
  blocked,
  noAttachments,
}: {
  composer: ComposerProps;
  blocked: boolean;
  noAttachments: boolean;
}) {
  const { draft, busy = false, touch, asked } = composer;
  const content = !!draft.text.trim() || !!draft.files.length;
  const sendDisabled =
    busy ||
    draft.sending ||
    blocked ||
    !!composer.livePreferences?.textChoice.busy ||
    !!composer.livePreferences?.textChoice.loading;
  return (
    <>
      <DraftFiles files={draft.files} disabled={draft.sending} remove={draft.remove} />
      <div className="flex flex-wrap items-end gap-1">
        <AttachMenu
          touch={touch}
          accept={draft.accept}
          disabled={busy || draft.sending || !!asked || noAttachments}
          add={draft.add}
        />
        <Field
          draft={draft}
          disabled={busy}
          placeholder={placeholder(composer)}
          sendDisabled={sendDisabled}
        />
        {content && (
          <IconButton label="Send" variant="primary" onClick={draft.send} disabled={sendDisabled}>
            <ArrowUp className="size-5" />
          </IconButton>
        )}
      </div>
    </>
  );
}

function TextModelChoice({ composer, direct }: { composer: ComposerProps; direct: boolean }) {
  const { livePreferences, asked, inCall } = composer;
  if (!livePreferences || asked) return null;
  return (
    <div className="flex flex-wrap items-start gap-x-1 px-2 empty:hidden">
      <ModelChoice
        preferences={livePreferences}
        inCall={inCall}
        disabled={composer.busy ?? false}
      />
      {direct ? (
        <p className="flex min-h-9 min-w-0 items-center px-2 text-sm text-muted">
          <span className="truncate">
            Typed text goes to call
            {livePreferences.displayedCall?.voice?.model
              ? ` · ${livePreferences.displayedCall.voice.model}`
              : ''}
            . Attachments use the text model.
          </span>
        </p>
      ) : (
        <TextModelPicker
          preferences={livePreferences}
          inCall={inCall}
          disabled={!!composer.busy || composer.draft.sending}
        />
      )}
    </div>
  );
}

function ModelChoice({
  preferences,
  inCall,
  disabled,
}: {
  preferences: LivePreferences;
  inCall: boolean;
  disabled: boolean;
}) {
  const { callReasoning, callReasoningApplies } = preferences.settings ?? {};
  const call = inCall ? callReasoning : undefined;
  const canUpdate = inCall && (callReasoningApplies === 'next-response' || call?.selectable);
  if (call && !canUpdate)
    return (
      <p className="flex min-h-9 min-w-0 items-center px-2 text-sm text-muted">
        <span className="truncate">
          {call.usesVoiceModel ? 'Call model' : 'Call reasoning'} · {call.model}
        </span>
      </p>
    );
  if (!inCall || !call) return null;
  return (
    <ReasoningPicker
      preferences={preferences}
      inCall={inCall}
      disabled={disabled}
      textOnly={false}
    />
  );
}
