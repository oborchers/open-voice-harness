import { Inbox, X } from 'lucide-react';
import { Tabs } from 'radix-ui';
import { useEffect, useRef, useState } from 'react';
import { Button, IconButton } from './button';
import { InboxFeed } from './inbox-feed';

import type { InboxAccess } from '../platform/inbox-api';
import type { InboxItem, InboxKind } from '@ovh/core/contracts';

const sections = [
  { kind: 'notice', title: 'Notices', empty: 'No notices in the inbox.' },
  { kind: 'question', title: 'Questions', empty: 'No open questions in the inbox.' },
  { kind: 'result', title: 'Results', empty: 'No recorded results in the inbox.' },
] as const;

export function InboxPanel({
  access,
  close,
  desktop,
  callConversation,
  openOrigin,
}: {
  access: InboxAccess;
  close: () => void;
  desktop: boolean;
  callConversation: string | undefined;
  openOrigin: (item: InboxItem) => void;
}) {
  const [kind, setKind] = useState<InboxKind>('notice');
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
      <Tabs.Root
        value={kind}
        onValueChange={(value) => setKind(value as InboxKind)}
        activationMode="manual"
        className="flex min-h-0 flex-1 flex-col"
      >
        <Tabs.List
          aria-label="Inbox categories"
          className="flex shrink-0 gap-1 border-b border-line px-2 pb-2"
        >
          {sections.map((section) => (
            <Tabs.Trigger key={section.kind} value={section.kind} asChild>
              <Button
                variant="ghost"
                className="flex-1 px-2 data-[state=active]:bg-soft data-[state=active]:text-ink"
              >
                {section.title}
              </Button>
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        {sections.map((section) => (
          <Tabs.Content
            key={section.kind}
            value={section.kind}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-5"
          >
            {kind === section.kind && (
              <InboxFeed {...{ access, section, openOrigin, callConversation }} />
            )}
          </Tabs.Content>
        ))}
      </Tabs.Root>
    </aside>
  );
}
