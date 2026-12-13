import { ArrowUp, Mic, MicOff, Phone, PhoneOff, X } from 'lucide-react';
import { Tooltip } from 'radix-ui';
import { useLayoutEffect, useRef, useState } from 'react';
import { callLabel } from '../state/call';
import type { CallState } from '../state/call';
import { AttachMenu } from './attach-menu';
import { IconButton } from './button';
import { cn } from './cn';
import { DraftFiles } from './draft-files';
import { Logo } from './logo';
import type { Draft } from './use-draft';

export interface ComposerProps {
  state: CallState;
  /** The agent question that the field currently answers. */
  asked?: { question: string; cancel: () => void };
  inCall: boolean;
  draft: Draft;
  touch: boolean;
  muted: boolean;
  toggleMute: () => void;
  interrupt: () => void;
  typedPending?: boolean;
  start: () => void;
  finish: () => void;
  startLabel?: string;
  /** Placed inside a page instead of docked at its bottom. */
  bare?: boolean;
  /** A start is under way, or a call runs elsewhere. */
  busy?: boolean;
}

/** The mark at the left: a dot behind it shows listening, pressing it interrupts an answer. */
function Mark({
  active,
  listening,
  interrupt,
}: {
  /** An answer can be interrupted, whether or not the microphone is muted. */
  active: boolean;
  listening: boolean;
  interrupt: () => void;
}) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          aria-label="Interrupt the answer"
          disabled={!active}
          onClick={interrupt}
          className="relative flex h-11 shrink-0 cursor-pointer items-center rounded-full pr-1 pl-2.5 disabled:cursor-default"
        >
          <Logo tone="idle" />
          {/* Placed beside the mark without taking room, so the mark never moves. */}
          {listening && (
            <span
              data-listening
              className="absolute -right-1 size-2 rounded-full bg-accent motion-safe:animate-pulse"
            />
          )}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          sideOffset={6}
          className="z-50 rounded-lg bg-ink px-2 py-1 text-xs text-bg"
        >
          Interrupt
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

/** A second line moves the field onto its own row, above the buttons, until it is empty again. */
function Field({
  draft,
  disabled,
  inCall,
  placeholder,
}: {
  draft: Draft;
  disabled: boolean;
  inCall: boolean;
  placeholder: string;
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
        draft.send();
      }}
      className={cn(
        'max-h-40 min-h-11 min-w-0 flex-1 resize-none bg-transparent py-2.5 text-base text-ink outline-none placeholder:text-muted disabled:opacity-50',
        tall && 'order-first basis-full pb-0 pl-2.5',
        // The call adds two buttons, which leave no room beside text on a phone.
        inCall && draft.text && 'max-sm:order-first max-sm:basis-full max-sm:pb-0 max-sm:pl-2.5',
      )}
    />
  );
}

/** Outside a call one button: send or start. In a call, hanging up always stays reachable. */
function Primary(props: ComposerProps) {
  const { draft, state, inCall } = props;
  const content = !!draft.text.trim() || !!draft.files.length;
  return (
    <>
      {inCall && (
        <IconButton
          label={
            state.phase === 'reconnecting' || state.status === 'reconnecting'
              ? 'Cancel reconnecting'
              : 'End conversation'
          }
          variant="danger"
          disabled={state.phase === 'ending'}
          onClick={props.finish}
        >
          <PhoneOff className="size-5" />
        </IconButton>
      )}
      {content && (
        <IconButton
          label="Send"
          variant="primary"
          onClick={draft.send}
          // Sending from the start page would select another conversation and end that call.
          disabled={draft.sending || props.busy}
        >
          <ArrowUp className="size-5" />
        </IconButton>
      )}
      {!content && !inCall && (
        <IconButton
          label={props.startLabel ?? 'Resume conversation'}
          variant="primary"
          onClick={props.start}
          disabled={props.busy}
        >
          <Phone className="size-5" />
        </IconButton>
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

function placeholder({ asked, muted, inCall }: ComposerProps): string {
  if (asked) return 'Answer the agent';
  return muted && inCall ? 'Muted' : 'Message';
}

/** What stands above the row: the call state, a refusal and the question being answered. */
function Status({ state, inCall, muted, draft, asked }: ComposerProps) {
  const label = inCall && !state.audioInterrupted ? callLabel(state) : '';
  const shown =
    muted && inCall && state.phase !== 'reconnecting' && state.status !== 'reconnecting'
      ? 'Microphone muted'
      : label;
  // The mark and the mute button show these two; other states are written out.
  const unseen = shown === 'Listening' || shown === 'Microphone muted';
  return (
    <>
      <p role="status" className={cn('pb-1 text-center text-sm text-muted', unseen && 'sr-only')}>
        {shown}
      </p>
      {draft.problem && (
        <p role="alert" className="mx-auto max-w-3xl px-2 pb-1 text-sm text-bad">
          {draft.problem}
        </p>
      )}
      {asked && <Question asked={asked} />}
    </>
  );
}

function Mute({ muted, toggle }: { muted: boolean; toggle: () => void }) {
  return (
    <IconButton
      label={muted ? 'Unmute microphone' : 'Mute microphone'}
      aria-pressed={muted}
      className={cn(muted && 'bg-soft text-danger hover:text-danger')}
      onClick={toggle}
    >
      {muted ? <MicOff className="size-5" /> : <Mic className="size-5" />}
    </IconButton>
  );
}

/** The one input row, shared by typing, attaching and the call. */
export function Composer(props: ComposerProps) {
  const { state, inCall, draft, muted, bare, busy = false } = props;
  const active = inCall && state.phase === 'active';
  return (
    <div
      className={cn(
        'text-left',
        bare ? 'w-full' : 'shrink-0 px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))]',
      )}
    >
      <Status {...props} />
      <div className="mx-auto w-full max-w-3xl rounded-[1.75rem] border border-line bg-raise p-1.5 shadow-sm focus-within:border-muted">
        <DraftFiles files={draft.files} disabled={draft.sending} remove={draft.remove} />
        <div className="flex flex-wrap items-end gap-1">
          <Mark
            active={active || props.typedPending === true}
            listening={active && !muted && !state.audioInterrupted}
            interrupt={props.interrupt}
          />
          <AttachMenu
            touch={props.touch}
            accept={draft.accept}
            disabled={busy || draft.sending || !!props.asked}
            add={draft.add}
          />
          <Field draft={draft} disabled={busy} inCall={inCall} placeholder={placeholder(props)} />
          <span className="ml-auto" />
          {inCall && <Mute muted={muted} toggle={props.toggleMute} />}
          <Primary {...props} />
        </div>
      </div>
    </div>
  );
}
