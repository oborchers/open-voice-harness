import { ContextMenu } from 'radix-ui';
import type { KeyboardEvent, ReactNode } from 'react';

export interface MenuEntry {
  label: string;
  run: () => void;
  disabled?: boolean;
}

const item =
  'flex min-h-11 cursor-pointer items-center rounded-lg px-3 text-sm outline-none data-[disabled]:cursor-default data-[disabled]:opacity-50 data-[highlighted]:bg-soft';

/** Shift and F10 or the menu key open it where the browser does not do that itself. */
function byKeys(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
  event.preventDefault();
  const box = event.currentTarget.getBoundingClientRect();
  const at = { bubbles: true, cancelable: true, clientX: box.left + 16, clientY: box.top + 16 };
  event.currentTarget.dispatchEvent(new MouseEvent('contextmenu', at));
}

/**
 * What is rarely wanted, behind a right click or a long press on the head of the card. The content
 * below keeps the menu of the browser.
 */
export function CardMenu({
  groups,
  more,
  bare,
  children,
}: {
  groups: MenuEntry[][];
  /** What follows the entries, such as a submenu. */
  more?: ReactNode;
  /** The child is the place of the menu itself, without a box around it. */
  bare?: boolean;
  children: ReactNode;
}) {
  const filled = groups.filter((group) => group.length);
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild {...(bare && { onKeyDown: byKeys })}>
        {bare ? (
          children
        ) : (
          <div onKeyDown={byKeys} className="select-none md:select-text">
            {children}
          </div>
        )}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className="z-50 min-w-56 rounded-xl border border-line bg-menu p-1.5 text-ink shadow-lg">
          {filled.map((group, at) => (
            <ContextMenu.Group key={group[0]!.label}>
              {at > 0 && <ContextMenu.Separator className="my-1 border-t border-line" />}
              {group.map(({ label, run, disabled }) => (
                <ContextMenu.Item
                  key={label}
                  className={item}
                  disabled={disabled ?? false}
                  onSelect={run}
                >
                  {label}
                </ContextMenu.Item>
              ))}
            </ContextMenu.Group>
          ))}
          {more}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
