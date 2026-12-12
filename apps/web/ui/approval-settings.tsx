import { useRef, useState } from 'react';
import { AlertDialog, RadioGroup } from 'radix-ui';
import { TriangleAlert } from 'lucide-react';
import type { Api } from '../platform/api';
import type { BrowserEnv } from '../platform/browser';
import { Button } from './button';
import { SettingsFooter, useSaveStatus } from './settings-status';

function ModeCard({
  value,
  title,
  description,
  recommended = false,
}: {
  value: string;
  title: string;
  description: string;
  recommended?: boolean;
}) {
  return (
    <RadioGroup.Item
      value={value}
      aria-label={recommended ? `${title} (recommended)` : title}
      className="flex w-full cursor-pointer items-center gap-3 rounded-xl border border-line p-4 text-left text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset data-[state=checked]:border-accent data-[state=checked]:bg-soft disabled:opacity-50"
    >
      <span className="flex size-4 shrink-0 items-center justify-center rounded-full border border-muted">
        <RadioGroup.Indicator className="size-2 rounded-full bg-accent" />
      </span>
      <span className="space-y-1">
        <span className="block text-sm font-medium">
          {title}
          {recommended && <span className="ml-2 text-xs font-normal text-accent">Recommended</span>}
        </span>
        <span className="block text-sm text-muted">{description}</span>
      </span>
    </RadioGroup.Item>
  );
}
function ConfirmAuto({
  open,
  close,
  confirm,
  status,
}: {
  open: boolean;
  close: () => void;
  confirm: () => void;
  status: ReturnType<typeof useSaveStatus>;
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
          onEscapeKeyDown={(event) => {
            if (status.busy) event.preventDefault();
          }}
          className="fixed top-1/2 left-1/2 z-[90] max-h-[90dvh] w-[min(28rem,92vw)] -translate-1/2 overflow-y-auto rounded-2xl bg-raise p-6 text-ink shadow-xl"
        >
          <AlertDialog.Title className="text-lg font-semibold">
            Turn on automatic approval?
          </AlertDialog.Title>
          <AlertDialog.Description asChild>
            <div className="mt-4 flex gap-3 rounded-xl border border-warn/30 bg-warn/10 p-4 text-sm text-warn">
              <TriangleAlert className="mt-0.5 size-5 shrink-0" />
              <p>
                Agents will run tools and change files without asking you. This applies to every
                conversation in this folder.
              </p>
            </div>
          </AlertDialog.Description>
          {status.failed && (
            <p role="alert" className="mt-3 text-sm text-bad">
              {status.notice}
            </p>
          )}
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <AlertDialog.Cancel asChild>
              <Button ref={cancel} disabled={status.busy}>
                Cancel
              </Button>
            </AlertDialog.Cancel>
            <Button
              variant="outline"
              className="border-warn/50 text-warn hover:bg-warn/10"
              disabled={status.busy}
              onClick={confirm}
            >
              Turn on automatic approval
            </Button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
export function ApprovalOptions({
  initial,
  api,
  env,
}: {
  initial: 'ask' | 'auto';
  api: Api;
  env: BrowserEnv;
}) {
  const [mode, setMode] = useState(initial);
  const [confirm, setConfirm] = useState(false);
  const status = useSaveStatus(env, 'Approval mode could not be saved. Try again.');
  const save = (next: 'ask' | 'auto') =>
    status.run(async () => {
      await api.setApprovalMode(next);
      setMode(next);
      setConfirm(false);
    });
  return (
    <section aria-labelledby="approval-settings-heading" className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
        <div>
          <h3 id="approval-settings-heading" className="font-medium">
            Agent approvals
          </h3>
          <p className="mt-1 text-sm text-muted">Applies immediately to this working folder.</p>
        </div>
        <RadioGroup.Root
          aria-label="Approval mode"
          value={mode}
          disabled={status.busy}
          onValueChange={(next) => {
            if (next === 'auto' && mode !== 'auto') setConfirm(true);
            else if (next === 'ask' && mode !== 'ask') void save('ask');
          }}
          className="space-y-3"
        >
          <ModeCard
            value="ask"
            title="Ask first"
            description="Review agent actions before they run."
            recommended
          />
          <ModeCard
            value="auto"
            title="Approve automatically"
            description="Allow agent actions without asking."
          />
        </RadioGroup.Root>
        {mode === 'auto' && (
          <p
            role="status"
            className="rounded-xl border border-warn/30 bg-warn/10 p-4 text-sm text-warn"
          >
            Automatic approval is on. Agents act without asking.
          </p>
        )}
      </div>
      <SettingsFooter status={status} />
      <ConfirmAuto
        open={confirm}
        close={() => setConfirm(false)}
        confirm={() => void save('auto')}
        status={status}
      />
    </section>
  );
}
