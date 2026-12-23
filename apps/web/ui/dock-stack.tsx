import type { ReactNode } from 'react';

/** The message field and the call dock. A wide screen puts the dock above the field. */
export function DockStack({
  children,
  reading = false,
}: {
  children: ReactNode;
  /** A text covers the history on a phone, so the call keys give it room. */
  reading?: boolean;
}) {
  return <div className={reading ? 'dock-stack is-reading' : 'dock-stack'}>{children}</div>;
}
