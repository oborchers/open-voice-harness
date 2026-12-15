import type { AgentCheck, CapabilityChange, CodingAgentTokenChange } from '@ovh/core/contracts';
import { AlertDialog, Switch } from 'radix-ui';
import { TriangleAlert } from 'lucide-react';
import { useId, useRef } from 'react';
import type { ReactNode } from 'react';
import { Button } from './button';

export interface Unlock {
  busy: boolean;
  /** A new token, held only while this panel is open. */
  secret: string | undefined;
  change(change: CapabilityChange): void;
  selectAgent(agent: string | null): void;
  checkAgent(agent: string): Promise<AgentCheck>;
  /** Shows the API keys page. */
  openKeys: () => void;
  token(change: CodingAgentTokenChange): void;
}

export const field =
  'h-11 w-full min-w-0 rounded-lg border border-line bg-bg px-3 text-base text-ink disabled:opacity-50';

export function Section({
  title,
  intro,
  children,
}: {
  title: string;
  intro: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="border-t border-line pt-6 pb-2 first:border-t-0">
      <h3 id={id} className="text-base font-semibold">
        {title}
      </h3>
      <p className="mt-1 mb-3 text-sm text-muted">{intro}</p>
      {children}
    </section>
  );
}

export function SwitchRow({
  label,
  detail,
  checked,
  disabled,
  change,
}: {
  label: string;
  detail: string;
  checked: boolean;
  disabled: boolean;
  change: (next: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex min-h-14 items-center justify-between gap-4 py-1.5">
      <label htmlFor={id} className="min-w-0 cursor-pointer">
        <span className="block text-sm font-medium">{label}</span>
        <span id={`${id}-detail`} className="block text-sm text-muted">
          {detail}
        </span>
      </label>
      <Switch.Root
        id={id}
        aria-label={label}
        aria-describedby={`${id}-detail`}
        checked={checked}
        disabled={disabled}
        onCheckedChange={change}
        className="h-6 w-11 shrink-0 cursor-pointer rounded-full border border-muted bg-bg data-[state=checked]:border-action data-[state=checked]:bg-action disabled:cursor-default disabled:opacity-50"
      >
        <Switch.Thumb className="block size-4 translate-x-[3px] rounded-full bg-muted transition-transform motion-reduce:transition-none data-[state=checked]:translate-x-[23px] data-[state=checked]:bg-on-action" />
      </Switch.Root>
    </div>
  );
}

/** Asks before a grant that lets the voice change the computer. */
export function ConfirmGrant({
  title,
  action,
  children,
  open,
  close,
  confirm,
}: {
  title: string;
  action: string;
  children: ReactNode;
  open: boolean;
  close: () => void;
  confirm: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <AlertDialog.Root open={open} onOpenChange={(next) => !next && close()}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-[80] bg-black/60" />
        <AlertDialog.Content
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            cancel.current?.focus();
          }}
          className="fixed top-1/2 left-1/2 z-[90] max-h-[90dvh] w-[min(28rem,92vw)] -translate-1/2 overflow-y-auto rounded-2xl bg-raise p-6 text-ink shadow-xl"
        >
          <AlertDialog.Title className="text-lg font-semibold">{title}</AlertDialog.Title>
          <AlertDialog.Description asChild>
            <div className="mt-4 flex gap-3 rounded-xl border border-warn/30 bg-warn/10 p-4 text-sm text-warn">
              <TriangleAlert aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
              <p>{children}</p>
            </div>
          </AlertDialog.Description>
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <AlertDialog.Cancel asChild>
              <Button ref={cancel}>Cancel</Button>
            </AlertDialog.Cancel>
            <Button
              variant="outline"
              className="border-warn/50 text-warn hover:bg-warn/10"
              onClick={confirm}
            >
              {action}
            </Button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
