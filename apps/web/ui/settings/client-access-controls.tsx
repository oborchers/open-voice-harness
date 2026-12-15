import type { CodingAgentTokenChange } from '@ovh/core/contracts';
import { useEffect, useId, useRef, useState, type FormEvent, type RefObject } from 'react';
import { Button } from '../button';
import { field } from '../unlock-kit';

export const transcriptScope =
  'Clients can check stored transcript proofs and read user speech and typed text by ID in this workspace.';

export type TokenChange = (change: CodingAgentTokenChange, trigger?: HTMLButtonElement) => void;

export function CreateClientToken({
  busy,
  nameRef,
  change,
}: {
  busy: boolean;
  nameRef: RefObject<HTMLInputElement | null>;
  change: TokenChange;
}) {
  const scope = useId();
  const create = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const sender = data.get('sender');
    if (typeof sender !== 'string') return;
    change({
      action: 'create',
      sender: sender.trim(),
      submit: data.has('submit'),
      ...(data.has('transcriptVerify') ? { transcriptVerify: true } : {}),
    });
  };
  return (
    <form onSubmit={create} className="mt-4">
      <fieldset disabled={busy} className="space-y-2">
        <label className="block space-y-1">
          <span className="block text-sm font-medium">Client name</span>
          <input
            ref={nameRef}
            name="sender"
            required
            maxLength={64}
            pattern={'[A-Za-z0-9][A-Za-z0-9 _.\\-]*'}
            defaultValue="coding-agent"
            className={field}
          />
        </label>
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
          <input type="checkbox" name="submit" className="size-4 shrink-0 accent-accent" />
          Allow job submission to enabled agents
        </label>
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm">
          <input
            type="checkbox"
            name="transcriptVerify"
            aria-describedby={scope}
            className="size-4 shrink-0 accent-accent"
          />
          Allow transcript verification
        </label>
        <p id={scope} className="text-sm text-muted">
          {transcriptScope}
        </p>
        <Button type="submit" variant="primary">
          Create token
        </Button>
      </fieldset>
    </form>
  );
}

type ReviewAction = 'transcript' | 'rotate' | 'revoke';
type TokenControlProps = {
  identity: string;
  issued: boolean;
  id: string;
  transcriptVerify: boolean;
  busy: boolean;
  change: TokenChange;
};

type ReviewProps = {
  id: string;
  identity: string;
  action: string;
  mode: ReviewAction;
  transcriptVerify: boolean;
  busy: boolean;
  cancel: () => void;
  confirm: () => void;
};

function consequence(mode: ReviewAction, transcriptVerify: boolean) {
  if (mode === 'revoke')
    return 'Open connections for this identity will close. A replacement token cannot retrieve its open question answers or job results. Work already accepted may continue.';
  if (mode === 'rotate')
    return 'The old token stops working and its open connections close. The new token keeps the same permissions and access to open questions and jobs.';
  return transcriptVerify
    ? 'The client loses access to transcript proofs and user text. Its open connections close. It can reconnect with the same token and retrieve its own answers and job results.'
    : `${transcriptScope} Open connections for this identity will close. Reconnect with the same token to use the new permission.`;
}

function Review({
  id,
  identity,
  action,
  mode,
  transcriptVerify,
  busy,
  cancel,
  confirm,
}: ReviewProps) {
  const cancelButton = useRef<HTMLButtonElement>(null);
  useEffect(() => cancelButton.current?.focus(), [action]);
  const confirmation = mode === 'revoke' ? 'revocation' : action.toLowerCase();
  return (
    <div id={id} className="space-y-2 rounded-lg border border-line bg-raise p-3 text-sm">
      <p className="font-medium [overflow-wrap:anywhere]">
        {action} for {identity}?
      </p>
      <p>{consequence(mode, transcriptVerify)}</p>
      <div className="flex flex-wrap gap-2">
        <Button ref={cancelButton} onClick={cancel}>
          Cancel
        </Button>
        <Button
          variant={mode === 'revoke' ? 'danger' : 'primary'}
          aria-label={`Confirm ${confirmation} for ${identity}`}
          disabled={busy}
          onClick={confirm}
        >
          {mode === 'transcript' ? 'Save permission' : action}
        </Button>
      </div>
    </div>
  );
}

function ReviewButton({
  mode,
  active,
  reviewId,
  label,
  identity,
  busy,
  select,
}: {
  mode: ReviewAction;
  active: boolean;
  reviewId: string;
  label: string;
  identity: string;
  busy: boolean;
  select: (mode: ReviewAction, button: HTMLButtonElement) => void;
}) {
  return (
    <Button
      variant={mode === 'transcript' ? 'outline' : 'ghost'}
      aria-disabled={busy}
      className={
        mode === 'transcript'
          ? 'aria-disabled:opacity-50 max-sm:w-full'
          : 'aria-disabled:opacity-50'
      }
      aria-label={`${label} for ${identity}`}
      aria-expanded={active}
      aria-controls={active ? reviewId : undefined}
      onClick={(event) => select(mode, event.currentTarget)}
    >
      {label}
    </Button>
  );
}

export function ClientTokenActions({
  identity,
  issued,
  id,
  transcriptVerify,
  busy,
  change,
}: TokenControlProps) {
  const [review, setReview] = useState<ReviewAction>();
  const returnTo = useRef<HTMLButtonElement>(null);
  const reviewId = useId();
  const reviewAction = (action: ReviewAction, button: HTMLButtonElement) => {
    if (busy) return;
    setReview(action);
    returnTo.current = button;
  };
  const cancel = () => {
    setReview(undefined);
    returnTo.current?.focus();
  };
  const confirm = () => {
    if (!review) return;
    cancel();
    change(
      review === 'transcript'
        ? { action: 'set-transcript-verify', id, transcriptVerify: !transcriptVerify }
        : { action: review, id },
      returnTo.current ?? undefined,
    );
  };
  const transcriptAction = transcriptVerify
    ? 'Remove transcript verification'
    : 'Allow transcript verification';
  const actions = {
    transcript: transcriptAction,
    rotate: 'Replace token',
    revoke: 'Revoke token',
  };
  const choices: ReviewAction[] = issued ? ['transcript', 'rotate', 'revoke'] : ['revoke'];
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {choices.map((mode) => (
          <ReviewButton
            key={mode}
            mode={mode}
            active={review === mode}
            reviewId={reviewId}
            label={actions[mode]}
            identity={identity}
            busy={busy}
            select={reviewAction}
          />
        ))}
      </div>
      {review && (
        <Review
          id={reviewId}
          identity={identity}
          action={actions[review]}
          mode={review}
          transcriptVerify={transcriptVerify}
          busy={busy}
          cancel={cancel}
          confirm={confirm}
        />
      )}
    </>
  );
}
