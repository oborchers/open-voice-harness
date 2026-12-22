import { Ellipsis } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import type { ReactNode, RefObject } from 'react';
import { cn } from './cn';
import { useMenuLayer } from './layers';

export const optionItem =
  'flex min-h-10 cursor-pointer items-center gap-3 rounded-lg px-3 text-sm outline-none data-highlighted:bg-soft pointer-coarse:min-h-11';

export function ConversationOptions({
  label,
  trigger,
  openingDialog,
  quiet,
  disabled,
  children,
}: {
  label: string;
  trigger: RefObject<HTMLButtonElement | null>;
  openingDialog: RefObject<boolean>;
  quiet?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  const menu = useMenuLayer();
  return (
    <DropdownMenu.Root {...menu}>
      <DropdownMenu.Trigger
        ref={trigger}
        aria-label={label}
        disabled={disabled}
        className={cn(
          'flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted hover:text-ink pointer-coarse:size-11',
          quiet &&
            'md:pointer-fine:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100 md:data-[state=open]:opacity-100',
        )}
      >
        <Ellipsis aria-hidden="true" className="size-4" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          onCloseAutoFocus={(event) => {
            if (openingDialog.current) event.preventDefault();
            openingDialog.current = false;
          }}
          className="z-50 min-w-40 rounded-xl border border-line bg-raise p-1 shadow-lg"
        >
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
