import { FileText } from 'lucide-react';
import type { ArtifactSummary } from '@ovh/core/contracts';
import { Button } from './button';
import { Skeleton } from './skeleton';
import type { ConversationTexts } from './use-conversation-texts';

/** The time today, the date before that, so that the meta line stays one line. */
function changedAt(time: string) {
  const at = new Date(time);
  return at.toDateString() === new Date().toDateString()
    ? at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : at.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

/** The one line under the name of a text or file: shown, unread, from whom and when. */
export function TextMeta({
  text: { revision, changedBy, updatedAt, unread },
  shown,
}: {
  text: ArtifactSummary;
  shown: boolean;
}) {
  const sender =
    changedBy.kind === 'client' && `${revision === 1 ? 'From' : 'Changed by'} ${changedBy.name}`;
  return (
    <span className="block text-xs wrap-anywhere text-muted">
      {shown && <span className="font-semibold text-ink">Shown · </span>}
      {unread && <span className="font-semibold text-accent">Unread · </span>}
      {sender && `${sender} · `}
      <time dateTime={updatedAt}>{changedAt(updatedAt)}</time>
    </span>
  );
}

function TextRow({
  text,
  shown,
  open,
}: {
  text: ArtifactSummary;
  shown: boolean;
  /** `byKey` is set when the row was chosen with the keyboard. */
  open: (byKey: boolean) => void;
}) {
  return (
    <li className="border-b border-line last:border-b-0">
      <button
        type="button"
        aria-current={shown || undefined}
        onClick={(event) => open(event.detail === 0)}
        className="flex min-h-11 w-full cursor-pointer items-start gap-x-3 rounded-lg py-2 text-left hover:bg-soft aria-current:bg-soft"
      >
        <FileText aria-hidden="true" className="mt-1 size-4 shrink-0 text-muted" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium wrap-anywhere">{text.title}</span>
          <TextMeta text={text} shown={shown} />
        </span>
      </button>
    </li>
  );
}

/** The texts of the conversation, the last written one first. */
export function TextRows({
  texts: { list, failed, refresh },
  shown,
  open,
}: {
  texts: ConversationTexts;
  /** The text on screen. */
  shown: string | undefined;
  open: (id: string, byKey: boolean) => void;
}) {
  // A file is listed under Files.
  const texts = list?.filter((text) => !text.file);
  return (
    <>
      {failed && (
        <div role="alert" className="flex flex-wrap items-center gap-2 pb-2 text-sm text-warn">
          Couldn’t load the texts.
          <Button variant="outline" size="sm" onClick={refresh}>
            Try again
          </Button>
        </div>
      )}
      {!list && !failed && (
        <div role="status" className="py-2">
          <span className="sr-only">Loading texts…</span>
          <Skeleton className="w-40" />
        </div>
      )}
      {!!texts?.length && (
        <>
          <h3 className="pt-1 text-xs font-semibold text-muted">Texts</h3>
          <ul aria-label="Conversation texts">
            {texts.map((text) => (
              <TextRow
                key={text.id}
                text={text}
                shown={text.id === shown}
                open={(byKey) => open(text.id, byKey)}
              />
            ))}
          </ul>
        </>
      )}
    </>
  );
}
