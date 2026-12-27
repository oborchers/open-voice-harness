import { ChevronRight, MessageSquare } from 'lucide-react';
import type { ReactNode } from 'react';
import type { InboxVersion } from '@ovh/core/contracts';
import { useSeenRow } from './seen-rows';
import { Topic } from './topic';

const card = 'w-full min-w-0 rounded-lg border-l-4 border-accent bg-accent/10';
const row = 'flex min-h-11 items-center gap-x-3 px-3 py-1.5';
const previewLength = 160;

/** The start of the text on one line, without the marks that only Markdown reads. */
function preview(text: string): string {
  const plain = text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:#{1,6}|>|[-*+])\s+/gm, '')
    .replace(/[*`~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return Array.from(plain).slice(0, previewLength).join('');
}

/** The sender's sentence about the subject, read before the message itself. */
export function MessageContext({ context }: { context: string }) {
  return (
    <p data-context className="mb-2 text-sm wrap-anywhere text-muted">
      {context}
    </p>
  );
}

function Sender({
  sender,
  topic,
  children,
}: {
  sender: string;
  topic?: string | undefined;
  children?: ReactNode;
}) {
  return (
    <>
      <MessageSquare className="size-5 shrink-0 text-accent" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold [overflow-wrap:anywhere] text-accent">
          Message from {sender}
        </span>
        {topic && <Topic topic={topic} />}
        {children}
      </span>
    </>
  );
}

/**
 * A message of another session or an outside sender. It is folded like a tool call. An open
 * question to the user is shown in full instead.
 */
export function SessionMessage({
  anchor,
  sender,
  topic,
  context,
  time,
  text,
  open,
  inbox,
  children,
}: {
  /** The element ID that a jump to this message looks for. */
  anchor: string;
  sender: string;
  topic?: string | undefined;
  context?: string | undefined;
  time: string;
  text: string;
  /** Still waits for the user, so it cannot be folded. */
  open?: boolean | undefined;
  inbox?: InboxVersion | undefined;
  children: ReactNode;
}) {
  // The line with the sender counts, so a long text counts without being read to its end.
  const line = useSeenRow(inbox);
  const clock = <span className="shrink-0 text-xs text-muted">{time}</span>;
  if (open)
    return (
      <div
        id={anchor}
        tabIndex={-1}
        data-session-message
        className={`${card} scroll-mt-6 focus:outline-2 focus:outline-accent`}
      >
        <div ref={line} className={row}>
          <Sender sender={sender} topic={topic} />
          {clock}
        </div>
        <div className="px-3 pb-3">
          {context && <MessageContext context={context} />}
          {children}
        </div>
      </div>
    );
  return (
    <details
      id={anchor}
      data-session-message
      className={`group/message scroll-mt-6 ${card}`}
      onToggle={({ currentTarget }) => {
        if (currentTarget.open) currentTarget.scrollIntoView({ block: 'nearest' });
      }}
    >
      <summary
        ref={line}
        className={`${row} cursor-pointer list-none rounded-lg [&::-webkit-details-marker]:hidden`}
      >
        <Sender sender={sender} topic={topic}>
          <span className="block truncate text-xs text-muted group-open/message:hidden">
            {preview(text)}
          </span>
        </Sender>
        {clock}
        <ChevronRight
          className="size-4 shrink-0 text-muted group-open/message:rotate-90"
          aria-hidden="true"
        />
      </summary>
      <div className="px-3 pb-3">
        {context && <MessageContext context={context} />}
        {children}
      </div>
    </details>
  );
}
