import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertDialog, RadioGroup } from 'radix-ui';
import { TriangleAlert } from 'lucide-react';
import type { Api } from '../platform/api';
import type { BrowserEnv } from '../platform/browser';
import { Button } from './button';
import { useLayer } from './layers';
import { saveSetting, settingsQueries } from './settings-queries';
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
  useLayer(() => {
    if (status.busy) return false;
    close();
    return true;
  }, open);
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
                Agent permission requests and enabled built-in tools can proceed without asking you.
                This applies to every conversation in this folder.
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
  mode,
  api,
  env,
}: {
  mode: 'ask' | 'auto';
  api: Api;
  env: BrowserEnv;
}) {
  const client = useQueryClient();
  const [confirm, setConfirm] = useState(false);
  const status = useSaveStatus(env, 'Approval mode could not be saved. Try again.');
  const save = (next: 'ask' | 'auto') =>
    status.run(async () => {
      await saveSetting(client, settingsQueries.approvalMode(api), async () => {
        await api.setApprovalMode(next);
        return next;
      });
      setConfirm(false);
    });
  return (
    <section aria-labelledby="approval-settings-heading" className="space-y-4">
      <h3 id="approval-settings-heading" className="sr-only">
        Approvals
      </h3>
      <p className="text-sm text-muted">
        Changes apply immediately to every conversation in this working folder.
      </p>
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
          description="Review agent permission requests and built-in tools that change files, run commands or make local web requests."
          recommended
        />
        <ModeCard
          value="auto"
          title="Approve automatically"
          description="Allow agent permissions and enabled built-in tools without asking."
        />
      </RadioGroup.Root>
      {mode === 'auto' && (
        <p
          role="status"
          className="rounded-xl border border-warn/30 bg-warn/10 p-4 text-sm text-warn"
        >
          Automatic approval is on. Agents and enabled built-in tools can act without asking.
        </p>
      )}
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
