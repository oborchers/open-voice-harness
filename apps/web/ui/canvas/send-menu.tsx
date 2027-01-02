import { ContextMenu, Dialog, DropdownMenu } from 'radix-ui';
import { useState, type ReactNode } from 'react';
import { Button } from '../button';
import { useLayer, useMenuLayer } from '../layers';
import { byArea, called, type CanvasThing, type Handing } from './use-handing';

const panel = 'z-50 min-w-52 rounded-xl border border-line bg-menu p-1.5 text-ink shadow-lg';
const entry =
  'flex min-h-11 cursor-pointer items-center justify-between gap-4 rounded-lg px-3 text-sm outline-none data-[disabled]:cursor-default data-[disabled]:opacity-50 data-[highlighted]:bg-soft';

/** Both menus of radix have the same pieces. */
type Menu = typeof ContextMenu | typeof DropdownMenu;

function Recipients({
  menu: Menu,
  handing,
  choose,
}: {
  menu: Menu;
  handing: Handing;
  choose: (to: string) => void;
}) {
  if (!handing.recipients.length)
    return (
      <Menu.Item className={entry} disabled>
        No one to send to yet
      </Menu.Item>
    );
  return byArea(handing.recipients).map(({ area, list }) => (
    <Menu.Group key={area}>
      {area && <Menu.Label className="px-3 pt-2 text-xs text-muted">{area}</Menu.Label>}
      {list.map(({ name, label }) => (
        <Menu.Item key={name} className={entry} onSelect={() => choose(name)}>
          {label ?? name}
        </Menu.Item>
      ))}
    </Menu.Group>
  ));
}

/** The instruction that goes with a thing, in the user's own words. */
function SendDialog({
  thing,
  to,
  handing,
  close,
}: {
  thing: CanvasThing;
  to: string;
  handing: Handing;
  close: () => void;
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [refused, setRefused] = useState<string>();
  useLayer(() => {
    close();
    return true;
  });
  const submit = async () => {
    if (!text.trim() || sending) return;
    setSending(true);
    const why = await handing.send(thing.number!, to, text);
    if (why === undefined) return close();
    setRefused(why);
    setSending(false);
  };
  return (
    <Dialog.Root open onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-50 w-[min(30rem,92vw)] -translate-1/2 rounded-2xl bg-raise p-6 text-ink shadow-xl"
        >
          <Dialog.Title className="text-lg font-semibold break-words">
            Send No. {thing.number} to {called(handing.recipients, to)}
          </Dialog.Title>
          <form
            className="mt-4"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <textarea
              aria-label="What should happen with it?"
              placeholder="What should happen with it?"
              value={text}
              rows={4}
              onChange={(event) => setText(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
                event.preventDefault();
                void submit();
              }}
              className="w-full rounded-lg border border-muted bg-bg p-3 text-base focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ink focus-visible:outline-solid"
            />
            {refused && (
              <p role="alert" className="mt-2 text-sm text-bad">
                {refused}
              </p>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <Dialog.Close asChild>
                <Button>Cancel</Button>
              </Dialog.Close>
              <Button type="submit" variant="primary" disabled={!text.trim() || sending}>
                {sending ? 'Sending…' : 'Send'}
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Until the recipient has fetched it, an order can be taken back. */
const waiting = (thing: CanvasThing) => (thing.sent?.state === 'sent' ? thing.sent : undefined);

/** "Send to" behind a right click or a long press on a window. */
export function SendMenu({
  thing,
  handing,
  children,
}: {
  thing: CanvasThing | undefined;
  handing: Handing;
  children: ReactNode;
}) {
  const [to, setTo] = useState<string>();
  if (thing?.number === undefined) return children;
  const back = waiting(thing);
  return (
    <>
      <ContextMenu.Root>
        <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Content className={panel}>
            <ContextMenu.Sub>
              <ContextMenu.SubTrigger className={entry}>
                Send to<span aria-hidden="true">›</span>
              </ContextMenu.SubTrigger>
              <ContextMenu.Portal>
                <ContextMenu.SubContent className={`${panel} max-h-[70dvh] overflow-y-auto`}>
                  <Recipients menu={ContextMenu} handing={handing} choose={setTo} />
                </ContextMenu.SubContent>
              </ContextMenu.Portal>
            </ContextMenu.Sub>
            {back && (
              <ContextMenu.Item
                className={entry}
                onSelect={() => void handing.withdraw(back.order)}
              >
                Take back from {called(handing.recipients, back.to)}
              </ContextMenu.Item>
            )}
          </ContextMenu.Content>
        </ContextMenu.Portal>
      </ContextMenu.Root>
      {to && <SendDialog {...{ thing, to, handing }} close={() => setTo(undefined)} />}
    </>
  );
}

/** "Send to" as a key of a card. */
export function SendKeys({ thing, handing }: { thing: CanvasThing; handing: Handing }) {
  const [to, setTo] = useState<string>();
  const menu = useMenuLayer();
  const back = waiting(thing);
  return (
    <>
      <DropdownMenu.Root {...menu}>
        <DropdownMenu.Trigger asChild>
          <Button variant="primary">Send to</Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content align="start" className={`${panel} max-h-[70dvh] overflow-y-auto`}>
            <Recipients menu={DropdownMenu} handing={handing} choose={setTo} />
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
      {back && (
        <Button onClick={() => void handing.withdraw(back.order)}>
          Take back from {called(handing.recipients, back.to)}
        </Button>
      )}
      {to && <SendDialog {...{ thing, to, handing }} close={() => setTo(undefined)} />}
    </>
  );
}
