import { Dialog } from 'radix-ui';
import type { ReactNode } from 'react';
import { cn } from './cn';
import { useLayer } from './layers';

/** The narrow-screen form of a side bar. */
export function Drawer({
  open,
  close,
  side,
  title,
  children,
  restoreFocus,
  full = false,
}: {
  open: boolean;
  close: () => void;
  side: 'left' | 'right';
  title: string;
  children: ReactNode;
  restoreFocus?: () => void;
  /** A whole page with Back, for a side area on a phone. */
  full?: boolean;
}) {
  useLayer(close, open);
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-30 bg-black/60" />
        <Dialog.Content
          aria-describedby={undefined}
          // Focusing the first button would pop up its tooltip on every opening.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus();
          }}
          onCloseAutoFocus={(event) => {
            if (!restoreFocus) return;
            event.preventDefault();
            restoreFocus();
          }}
          className={cn(
            'fixed inset-y-0 z-40 flex flex-col border-line bg-side shadow-xl',
            full ? 'inset-x-0 w-full' : 'w-[min(20rem,88vw)]',
            !full && (side === 'left' ? 'left-0 border-r' : 'right-0 border-l'),
          )}
        >
          <Dialog.Title className="sr-only">{title}</Dialog.Title>
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
