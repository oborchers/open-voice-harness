import { ChevronLeft, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { ReactNode, Ref } from 'react';
import { Button, IconButton } from './button';

/**
 * The head of a side area: Back on a phone, Close on a desktop, the title and at most one
 * main action. Inbox, Tasks, Files, Usage and Settings share it.
 */
export function SideHead({
  title,
  narrow,
  close,
  action,
  heading,
  icon,
}: {
  title: string;
  narrow: boolean;
  close: () => void;
  action?: ReactNode;
  heading?: Ref<HTMLHeadingElement> | undefined;
  icon?: ReactNode;
}) {
  return (
    <div className="flex min-h-14 shrink-0 items-center gap-2 pr-2 pl-2 md:pl-4">
      {narrow && (
        <Button variant="ghost" size="sm" className="px-2" onClick={close}>
          <ChevronLeft className="size-5" aria-hidden="true" /> Back
        </Button>
      )}
      <h2
        ref={heading}
        tabIndex={-1}
        className="flex min-w-0 flex-1 items-center gap-2 truncate text-base font-semibold outline-none"
      >
        {icon}
        {title}
      </h2>
      {action}
      {!narrow && (
        <IconButton label={`Close ${title.toLowerCase()}`} onClick={close}>
          <X className="size-4" aria-hidden="true" />
        </IconButton>
      )}
    </div>
  );
}

/** A side area with its head. Only the content differs between areas. */
export function SideArea({
  title,
  narrow,
  close,
  action,
  heading,
  children,
}: {
  title: string;
  narrow: boolean;
  close: () => void;
  action?: ReactNode;
  heading?: Ref<HTMLHeadingElement> | undefined;
  children: ReactNode;
}) {
  const own = useRef<HTMLHeadingElement>(null);
  // A desktop panel takes focus on opening and closes with Escape; a phone page is a dialog.
  useEffect(() => {
    if (!narrow) own.current?.focus();
  }, [narrow]);
  return (
    <aside
      aria-label={title}
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-side"
      onKeyDown={(event) => {
        if (!narrow && event.key === 'Escape' && !event.defaultPrevented) close();
      }}
    >
      <SideHead
        {...{ title, narrow, close }}
        heading={heading ?? own}
        {...(action ? { action } : {})}
      />
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-6">{children}</div>
    </aside>
  );
}
