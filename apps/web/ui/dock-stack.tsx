import type { ReactNode } from 'react';

/** The message field and the call dock. A wide screen puts the dock above the field. */
export function DockStack({ children }: { children: ReactNode }) {
  return <div className="dock-stack">{children}</div>;
}
