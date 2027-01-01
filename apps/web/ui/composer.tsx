import { ArrowUp, Phone, Square, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { recoverWebKitPaste } from '../platform/paste';
import { AttachMenu } from './attach-menu';
import type { RareAction } from './attach-menu';
import { ModelChoice } from './model-choice';
import { CallNotices } from './reasoning-picker';
import { IconButton } from './button';
import { cn } from './cn';
import { DraftFiles } from './draft-files';
import type { LivePreferences } from './live-preferences';
import type { Draft } from './use-draft';
import { lineMeasure, narrowWidth, needsFullWidth } from './field-lines';
import { ClearKey, useClearUndo } from './composer-clear';
import type { ClearUndo } from './composer-clear';

/** Outlives one composer: a send from the start page puts another one in its place. */
interface SendGuard {
  /** A send was under way when the key was last drawn. */
  sending: boolean;
  /** Taps on the key that took Send's place are ignored until then. */
  until: number;
}

export interface ComposerProps {
  sendGuard: RefObject<SendGuard>;
  /** The agent question that the field currently answers. */
  asked?: { question: string; cancel: () => void };
  inCall: boolean;
  draft: Draft;
  touch: boolean;
  /** Runs work after a delay and returns the way to cancel it. */
  later: (work: () => void, milliseconds?: number) => () => void;
  livePreferences?: LivePreferences;
  stopMessage?: () => void;
  /** Starts a call from the phone key in the field, offered while no call runs. */
  start?: () => void;
  /** Placed inside a page instead of docked at its bottom. */
  bare?: boolean;
  /** A start is under way, or a call runs elsewhere. */
  busy?: boolean;
  /** Rare actions that sit below the attachments in the plus menu. */
  actions?: RareAction[];
}

/** The field grows with the text up to 38% of the visible height, then it scrolls in itself. */
function Field({
  draft,
  disabled,
  placeholder,
  sendDisabled,
  touch,
  full,
  setFull,
}: {
  draft: Draft;
  disabled: boolean;
  placeholder: string;
  sendDisabled: boolean;
  touch: boolean;
  full: boolean;
  setFull: (full: boolean) => void;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const pasted = useRef<ReturnType<typeof recoverWebKitPaste>>(undefined);
  // A new width, such as a rotation or a side panel, can change what fits between the keys.
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const row = field.current?.closest<HTMLElement>('[data-row]');
    if (!row || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(() => setWidth(row.clientWidth));
    watch.observe(row);
    return () => watch.disconnect();
  }, []);
  useLayoutEffect(() => {
    const node = field.current!;
    const row = node.closest<HTMLElement>('[data-row]');
    if (row) {
      const wide = needsFullWidth(draft.text, narrowWidth(row, 24), lineMeasure(node));
      if (wide !== full) setFull(wide);
    }
    // The height follows the text; the CSS maximum follows the visible height, then the field scrolls.
    node.style.height = 'auto';
    node.style.height = `${node.scrollHeight}px`;
    // Keep the caret in view when the text grows at its end, such as after a paste.
    if (node.ownerDocument.activeElement === node && node.selectionStart === node.value.length)
      node.scrollTop = node.scrollHeight;
  }, [draft.text, full, setFull, width]);
  return (
    <textarea
      ref={field}
      rows={1}
      aria-label="Message"
      placeholder={placeholder}
      value={draft.text}
      disabled={disabled}
      readOnly={draft.sending}
      onChange={(event) => {
        draft.write(event.target.value);
        pasted.current?.(draft.replaceUnchanged());
        pasted.current = undefined;
      }}
      onPaste={(event) => {
        pasted.current = recoverWebKitPaste(event.currentTarget);
        const files = [...event.clipboardData.files];
        if (!files.length) return;
        // Keep native text insertion, selection and undo, also when files accompany text.
        // An image may be a text preview, but dropping it could discard a real attachment.
        draft.add(files);
      }}
      enterKeyHint={touch ? 'enter' : 'send'}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
        // Cmd or Ctrl with Enter sends everywhere. Plain Enter sends on a desktop and adds a line on touch.
        if (!(event.metaKey || event.ctrlKey || (!touch && !event.shiftKey))) return;
        event.preventDefault();
        if (!sendDisabled) draft.send();
      }}
      className="block max-h-[calc(var(--visible-height,100dvh)*0.38)] min-h-11 w-full overscroll-contain min-w-0 resize-none bg-transparent px-3 py-2.5 text-base text-ink outline-none placeholder:text-muted disabled:opacity-50"
    />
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

/** What stands above the field: a refusal and the question being answered. */
function Status({ draft, asked }: ComposerProps) {
  return (
    <>
      {draft.problem && (
        <p role="alert" className="mx-auto max-w-3xl px-2 pb-1 text-sm text-bad">
          {draft.problem}
        </p>
      )}
      {asked && <Question asked={asked} />}
    </>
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
        'composer space-y-2 text-left',
        props.bare ? 'w-full' : 'shrink-0 px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))]',
      )}
    >
      <Status {...props} />
      {problem && (
        <p role="status" className="mx-auto max-w-3xl px-2 text-sm text-muted">
          {problem}
        </p>
      )}
      <div className="mx-auto w-full max-w-3xl rounded-[1.75rem] border border-line bg-raise p-1.5 shadow-sm focus-within:border-muted">
        <MessageEntry
          composer={props}
          blocked={!!problem}
          noAttachments={!!typed?.problem}
          direct={direct}
        />
      </div>
    </div>
  );
}

/** A reload cut a send short, so the server may hold this text already. */
function UncertainNote({ draft }: { draft: Draft }) {
  if (!draft.uncertain) return null;
  return (
    <p role="status" className="px-3 pt-1 pb-1 text-sm text-muted">
      This message may already have been sent. Check the conversation before you send it again.
    </p>
  );
}

/** Files cannot survive a reload, so their names stay as a reminder to choose them again. */
function LostFiles({ draft }: { draft: Draft }) {
  if (!draft.lost.length) return null;
  return (
    <div role="status" className="flex items-start gap-1 px-3 pt-1 pb-1 text-sm text-muted">
      <p className="min-w-0 flex-1">
        Attach again after the reload: {draft.lost.join(', ')}. Files are not kept.
      </p>
      <IconButton
        label="Dismiss attachment reminder"
        size="sm"
        className="px-2"
        onClick={draft.dismissLost}
      >
        <X className="size-4" />
      </IconButton>
    </div>
  );
}

/**
 * The one action on the right, always in the same place: send when there is a draft, also while a
 * reply runs (the server queues it), otherwise stop a running reply, start a call or an inactive send.
 */
function EndAction({
  composer,
  content,
  sendDisabled,
}: {
  composer: ComposerProps;
  content: boolean;
  sendDisabled: boolean;
}) {
  const { draft, stopMessage, start, inCall, busy = false } = composer;
  // A double tap on Send must not hit the Stop or Start call key that takes its place a moment later.
  const guard = composer.sendGuard;
  const replaced = !content && (!!stopMessage || (!inCall && !!start));
  useEffect(() => {
    if (replaced && guard.current.sending) guard.current.until = Date.now() + 400;
    guard.current.sending = draft.sending;
  }, [replaced, draft.sending, guard]);
  const settled = (act: () => void) => () => {
    if (Date.now() >= guard.current.until) act();
  };
  if (content)
    return (
      <IconButton label="Send" variant="primary" onClick={draft.send} disabled={sendDisabled}>
        <ArrowUp className="size-5" />
      </IconButton>
    );
  if (stopMessage)
    return (
      <IconButton label="Stop message" variant="primary" onClick={settled(stopMessage)}>
        <Square className="size-4 fill-current" />
      </IconButton>
    );
  if (!inCall && start)
    return (
      <IconButton label="Start call" variant="primary" onClick={settled(start)} disabled={busy}>
        <Phone className="size-5" />
      </IconButton>
    );
  // Nothing to send: the key stays in its place, inactive.
  return (
    <IconButton label="Send" variant="primary" disabled>
      <ArrowUp className="size-5" />
    </IconButton>
  );
}

/** Why the send action is off: nothing to send to, a save in flight, or a refusal. */
function sendBlocked(composer: ComposerProps, blocked: boolean) {
  const { draft, busy = false, livePreferences } = composer;
  return (
    busy ||
    draft.sending ||
    blocked ||
    !!livePreferences?.textChoice.busy ||
    !!livePreferences?.textChoice.loading
  );
}

/** The model icon, placed with the keys. */
function ModelKey({
  composer,
  direct,
  full,
  lead,
}: {
  composer: ComposerProps;
  direct: boolean;
  full: boolean;
  /** The first key on the right takes the free space before it. */
  lead: boolean;
}) {
  const { draft, busy = false, inCall, bare, livePreferences } = composer;
  return (
    <div data-key className={cn(full && 'order-3', full && lead && 'ml-auto')}>
      <ModelChoice
        preferences={livePreferences!}
        inCall={inCall}
        direct={direct}
        home={!!bare}
        files={!!draft.files.length}
        text={!!draft.text.trim()}
        disabled={busy || draft.sending}
      />
    </div>
  );
}

type KeyProps = {
  composer: ComposerProps;
  noAttachments: boolean;
  direct: boolean;
  sendDisabled: boolean;
  full: boolean;
  clearing: ClearUndo;
};

/** The attach key on the left. */
function AttachKey({ composer, noAttachments, full }: KeyProps) {
  const { draft, busy = false, touch, asked, actions } = composer;
  return (
    <div data-key className={cn(full && 'order-2')}>
      <AttachMenu
        touch={touch}
        accept={draft.accept}
        disabled={busy || draft.sending || !!asked || noAttachments}
        add={draft.add}
        {...(actions ? { actions } : {})}
      />
    </div>
  );
}

/** The keys on the right: clear or undo, the model icon and the one action. */
function EndKeys({ composer, direct, sendDisabled, full, clearing }: KeyProps) {
  const { draft, busy = false, asked, livePreferences } = composer;
  const model = !!livePreferences && !asked;
  const content = !!draft.text.trim() || !!draft.files.length;
  const clearKey = clearing.undoable || (full && !!draft.text);
  return (
    <>
      {clearKey && (
        <div data-key className={cn(full && 'order-3 ml-auto')}>
          <ClearKey
            clearing={clearing}
            text={!!draft.text}
            wide={full}
            disabled={busy || draft.sending}
          />
        </div>
      )}
      {model && <ModelKey composer={composer} direct={direct} full={full} lead={!clearKey} />}
      <div data-key className={cn(full && 'order-4', full && !model && !clearKey && 'ml-auto')}>
        <EndAction composer={composer} content={content} sendDisabled={sendDisabled} />
      </div>
    </>
  );
}

/**
 * The input row: attach, field, model icon and the one action on the right. One line sits between
 * the keys. Longer text takes the whole width and the keys wait in a row below, in the same elements.
 */
function InputRow(props: {
  composer: ComposerProps;
  noAttachments: boolean;
  direct: boolean;
  sendDisabled: boolean;
}) {
  const { composer, direct, sendDisabled } = props;
  const { draft, busy = false, asked } = composer;
  const placeholder = asked ? 'Answer the agent' : direct ? 'Write to the call' : 'Message';
  const [full, setFull] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const clearing = useClearUndo(draft, row, composer.later);
  return (
    <div ref={row} data-row className="flex flex-wrap items-end gap-x-1">
      <AttachKey {...props} full={full} clearing={clearing} />
      <div className={cn('min-w-0', full ? 'order-1 w-full' : 'flex-1')}>
        <Field
          draft={draft}
          disabled={busy}
          placeholder={placeholder}
          sendDisabled={sendDisabled}
          touch={composer.touch}
          full={full}
          setFull={setFull}
        />
      </div>
      <EndKeys {...props} full={full} clearing={clearing} />
    </div>
  );
}

function MessageEntry({
  composer,
  blocked,
  noAttachments,
  direct,
}: {
  composer: ComposerProps;
  blocked: boolean;
  noAttachments: boolean;
  direct: boolean;
}) {
  const { draft, asked, inCall, livePreferences } = composer;
  return (
    <>
      <DraftFiles
        files={draft.files}
        disabled={draft.sending}
        remove={draft.remove}
        native={livePreferences?.textChoice.nativeMediaTypes}
      />
      <UncertainNote draft={draft} />
      <LostFiles draft={draft} />
      <InputRow
        composer={composer}
        noAttachments={noAttachments}
        direct={direct}
        sendDisabled={sendBlocked(composer, blocked)}
      />
      {livePreferences && !asked && <CallNotices preferences={livePreferences} inCall={inCall} />}
    </>
  );
}
