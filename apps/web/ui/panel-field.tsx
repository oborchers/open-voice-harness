import type { ReactNode } from 'react';

/** One field of the model panel: a small grey name above its control, the same for Call and Text. */
export function PanelField({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted">{title}</p>
      {children}
    </div>
  );
}
