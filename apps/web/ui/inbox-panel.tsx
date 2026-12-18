import { Inbox, X } from 'lucide-react';
import { Tabs } from 'radix-ui';
import { useEffect, useRef, useState } from 'react';
import { Button, IconButton } from './button';
import { InboxFeed } from './inbox-feed';
import type { useInboxStatus } from './use-inbox-status';

import type { InboxAccess } from '../platform/inbox-api';
import type { InboxItem, InboxKind, InboxReadFilter, InboxStatus } from '@ovh/core/contracts';

const views = [
  { view: 'unread', title: 'New' },
  { view: 'read', title: 'Read' },
] as const;
const kinds = [
  { kind: 'notice', title: 'Notices' },
  { kind: 'question', title: 'Questions' },
  { kind: 'result', title: 'Results' },
] as const;
const empty = {
  notice: { unread: 'No new notices.', read: 'No read notices.' },
  question: { unread: 'No new questions.', read: 'No read questions.' },
  result: { unread: 'No new results.', read: 'No read results.' },
} as const;

type Counts = InboxStatus['counts'];
const viewTotal = (counts: Counts, view: InboxReadFilter) =>
  counts.notice[view] + counts.question[view] + counts.result[view];

/** The count the server holds for exactly the entries the same filtered list returns. */
function Count({ value }: { value: number | undefined }) {
  return value === undefined ? null : (
    <span className="ml-1.5 font-normal text-muted tabular-nums">{value}</span>
  );
}

/** Start on the first category that has something new, then keep the reader's choice. */
function useChosenKind(status: ReturnType<typeof useInboxStatus>) {
  const [chosen, setChosen] = useState<InboxKind>();
  const { counts, failed } = status;
  useEffect(() => {
    if (chosen !== undefined || (counts === undefined && !failed)) return;
    setChosen(kinds.find(({ kind }) => counts?.[kind].unread)?.kind ?? 'notice');
  }, [chosen, counts, failed]);
  return [chosen, setChosen] as const;
}

export function InboxPanel({
  access,
  status,
  close,
  desktop,
  callConversation,
  openOrigin,
}: {
  access: InboxAccess;
  status: ReturnType<typeof useInboxStatus>;
  close: () => void;
  desktop: boolean;
  callConversation: string | undefined;
  openOrigin: (item: InboxItem) => void;
}) {
  const [view, setView] = useState<InboxReadFilter>('unread');
  const [chosen, setChosen] = useChosenKind(status);
  // Numbers from before a failed refresh would sit next to a newer list.
  const shownCounts = status.failed ? undefined : status.counts;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (desktop) heading.current?.focus();
  }, [desktop]);
  return (
    <aside
      aria-label="Inbox"
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-side"
      onKeyDown={(event) => {
        if (desktop && event.key === 'Escape' && !event.defaultPrevented) close();
      }}
    >
      <div className="flex min-h-14 shrink-0 items-center justify-between gap-2 pr-2 pl-4">
        <h2 ref={heading} className="flex items-center gap-2 text-base font-semibold" tabIndex={-1}>
          <Inbox className="size-4 text-muted" aria-hidden="true" />
          Inbox
        </h2>
        <IconButton label="Close inbox" onClick={close}>
          <X className="size-4" aria-hidden="true" />
        </IconButton>
      </div>
      <InboxReadAll access={access} status={status} />
      <Tabs.Root
        value={view}
        onValueChange={(value) => setView(value as InboxReadFilter)}
        activationMode="manual"
        className="flex min-h-0 flex-1 flex-col"
      >
        <Tabs.List aria-label="Inbox views" className="flex shrink-0 gap-1 px-2 pb-1">
          {views.map(({ view: value, title }) => (
            <Tabs.Trigger key={value} value={value} asChild>
              <Button
                variant="ghost"
                className="flex-1 px-2 font-semibold data-[state=active]:bg-soft data-[state=active]:text-ink"
              >
                {title}
                <Count value={shownCounts && viewTotal(shownCounts, value)} />
              </Button>
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        {views.map(({ view: value }) => (
          <Tabs.Content key={value} value={value} className="flex min-h-0 flex-1 flex-col">
            {view === value && chosen !== undefined && (
              <KindTabs
                {...{ access, openOrigin, callConversation, chosen }}
                view={value}
                counts={shownCounts}
                status={status}
                choose={setChosen}
              />
            )}
          </Tabs.Content>
        ))}
      </Tabs.Root>
    </aside>
  );
}

function KindTabs({
  access,
  openOrigin,
  callConversation,
  chosen,
  view,
  counts,
  status,
  choose,
}: Pick<Parameters<typeof InboxPanel>[0], 'access' | 'openOrigin' | 'callConversation'> & {
  chosen: InboxKind;
  view: InboxReadFilter;
  counts: Counts | undefined;
  status: ReturnType<typeof useInboxStatus>;
  choose: (kind: InboxKind) => void;
}) {
  return (
    <Tabs.Root
      value={chosen}
      onValueChange={(next) => choose(next as InboxKind)}
      activationMode="manual"
      className="flex min-h-0 flex-1 flex-col"
    >
      <Tabs.List
        aria-label="Inbox categories"
        className="flex shrink-0 gap-1 border-b border-line px-2 pb-2"
      >
        {kinds.map(({ kind, title }) => (
          <Tabs.Trigger key={kind} value={kind} asChild>
            <Button
              variant="ghost"
              className="flex-1 px-2 text-xs data-[state=active]:bg-soft data-[state=active]:text-ink"
            >
              {title}
              <Count value={counts?.[kind][view]} />
            </Button>
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      <Tabs.Content
        value={chosen}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-5"
      >
        <InboxFeed
          key={`${view}:${chosen}`}
          {...{ access, openOrigin, callConversation }}
          section={{ kind: chosen, readState: view, empty: empty[chosen][view] }}
          revision={status.revision}
          changed={status.refresh}
        />
      </Tabs.Content>
    </Tabs.Root>
  );
}

function InboxReadAll({
  access,
  status,
}: {
  access: InboxAccess;
  status: ReturnType<typeof useInboxStatus>;
}) {
  const [state, setState] = useState<'saving' | 'failed'>();
  const mark = async () => {
    setState('saving');
    try {
      await access.readAll();
      setState(undefined);
      status.refresh();
    } catch {
      setState('failed');
    }
  };
  return (
    <div className="px-4 pb-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="text-xs text-muted">
          {status.failed
            ? 'Unread count unavailable.'
            : status.count === undefined
              ? 'Loading unread count…'
              : `${status.count} unread`}
        </p>
        <Button
          variant="ghost"
          aria-disabled={state === 'saving'}
          onClick={() => {
            if (state !== 'saving') void mark();
          }}
        >
          {state === 'saving' ? 'Marking…' : 'Mark all as read'}
        </Button>
      </div>
      {state === 'failed' && (
        <p role="alert" className="text-sm text-bad">
          Could not mark all as read. Try again.
        </p>
      )}
      {status.failed && (
        <Button variant="ghost" onClick={status.refresh}>
          Refresh unread count
        </Button>
      )}
    </div>
  );
}
