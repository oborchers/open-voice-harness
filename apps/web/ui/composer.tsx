import { ArrowUp, Phone, Square, X } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import { AttachMenu } from './attach-menu';
import type { RareAction } from './attach-menu';
import { ModelChoice } from './model-choice';
import { CallNotices } from './reasoning-picker';
import { Button, IconButton } from './button';
import { cn } from './cn';
import { DraftFiles } from './draft-files';
import type { LivePreferences } from './live-preferences';
import type { Draft } from './use-draft';

export interface ComposerProps {
  /** The agent question that the field currently answers. */
  asked?: { question: string; cancel: () => void };
  inCall: boolean;
  draft: Draft;
  touch: boolean;
  livePreferences?: LivePreferences;
  stopMessage?: () => void;
  /** Resumes the conversation by call, offered while no call runs. */
  start?: () => void;
  /** Placed inside a page instead of docked at its bottom. */
  bare?: boolean;
  /** A start is under way, or a call runs elsewhere. */
  busy?: boolean;
  /** Rare actions that sit below the attachments in the plus menu. */
  actions?: RareAction[];
}

/** The field spans the full width of the composer and grows with the text. */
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
  useLayoutEffect(() => {
    const node = field.current!;
    node.style.height = 'auto';
    node.style.height = `${Math.min(node.scrollHeight, 160)}px`;
  }, [draft.text]);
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
      className="block max-h-40 min-h-11 w-full min-w-0 resize-none bg-transparent px-3 py-2.5 text-base text-ink outline-none placeholder:text-muted disabled:opacity-50"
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

function ConversationControls({ inCall, start, busy, bare }: ComposerProps) {
  if (inCall || !start || bare) return null;
  return (
    <div
      className="flex flex-wrap items-center justify-center gap-2"
      role="group"
      aria-label="Conversation controls"
    >
      <Button variant="primary" onClick={start} disabled={busy}>
        <Phone className="size-4" aria-hidden="true" /> Resume conversation
      </Button>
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
      <ConversationControls {...props} />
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

/** The one action on the right: stop a running reply, send, or start a call. Same place always. */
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
  if (stopMessage)
    return (
      <IconButton label="Stop message" variant="primary" onClick={stopMessage}>
        <Square className="size-4 fill-current" />
      </IconButton>
    );
  if (content)
    return (
      <IconButton label="Send" variant="primary" onClick={draft.send} disabled={sendDisabled}>
        <ArrowUp className="size-5" />
      </IconButton>
    );
  if (!inCall && start)
    return (
      <IconButton label="Start call" variant="primary" onClick={start} disabled={busy}>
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

/** The input row: attach, field, model icon and the one action on the right. */
function InputRow({
  composer,
  noAttachments,
  direct,
  sendDisabled,
}: {
  composer: ComposerProps;
  noAttachments: boolean;
  direct: boolean;
  sendDisabled: boolean;
}) {
  const { draft, busy = false, touch, asked, inCall, bare, livePreferences, actions } = composer;
  const placeholder = asked ? 'Answer the agent' : direct ? 'Write to the call' : 'Message';
  const content = !!draft.text.trim() || !!draft.files.length;
  return (
    <div className="flex items-end gap-1">
      <AttachMenu
        touch={touch}
        accept={draft.accept}
        disabled={busy || draft.sending || !!asked || noAttachments}
        add={draft.add}
        {...(actions ? { actions } : {})}
      />
      <div className="min-w-0 flex-1">
        <Field
          draft={draft}
          disabled={busy}
          placeholder={placeholder}
          sendDisabled={sendDisabled}
        />
      </div>
      {livePreferences && !asked && (
        <ModelChoice
          preferences={livePreferences}
          inCall={inCall}
          direct={direct}
          home={!!bare}
          files={!!draft.files.length}
          text={!!draft.text.trim()}
          disabled={busy || draft.sending}
        />
      )}
      <EndAction composer={composer} content={content} sendDisabled={sendDisabled} />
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
      <DraftFiles files={draft.files} disabled={draft.sending} remove={draft.remove} />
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
