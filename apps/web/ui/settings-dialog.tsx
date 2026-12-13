import { Dialog, Tabs } from 'radix-ui';
import { KeyRound, X } from 'lucide-react';
import { useEffect, useRef, useState, type Ref } from 'react';
import type { LiveSettings, EarconSettings } from '@ovh/core/contracts';
import type { Api } from '../platform/api';
import type { BrowserEnv } from '../platform/browser';
import { LiveOptions } from './live-settings';
import { EarconOptions } from './earcon-settings';
import { ApprovalOptions } from './approval-settings';
import { Button } from './button';
import { DeviceOptions } from './device-options';
import { EffectiveConfiguration } from './effective-configuration';
import { UnlockOptions } from './unlock';
import type { Ports } from './hooks';

const tabStyle =
  'min-h-11 cursor-pointer rounded-lg px-3 text-sm text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset data-[state=active]:bg-soft data-[state=active]:font-medium data-[state=active]:text-ink';
const panelStyle = 'flex min-h-0 flex-1 flex-col outline-none data-[state=inactive]:hidden';
type SettingsPorts = { api: Api; env: BrowserEnv; device?: Ports['device'] };

function Category({ value, children }: { value: string; children: string }) {
  return (
    <Tabs.Trigger value={value} className={tabStyle}>
      {children}
    </Tabs.Trigger>
  );
}

function useEditableSettings(api: Api, loadEditable: boolean) {
  const [data, setData] = useState<{
    live: LiveSettings;
    earcons: EarconSettings;
    mode: 'ask' | 'auto';
  }>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!loadEditable || data) return;
    let mounted = true;
    setFailed(false);
    void Promise.all([api.liveSettings(), api.approvalMode(), api.earconSettings()]).then(
      ([live, mode, earcons]) => {
        if (mounted) setData({ live, mode, earcons });
      },
      () => {
        if (mounted) setFailed(true);
      },
    );
    return () => {
      mounted = false;
    };
  }, [api, attempt, data, loadEditable]);
  return { data, failed, retry: () => setAttempt((previous) => previous + 1) };
}

function SettingsContent({
  api,
  env,
  device,
  initialTrigger,
}: SettingsPorts & { initialTrigger: Ref<HTMLButtonElement> }) {
  const [tab, setTab] = useState('voice');
  const loadEditable = tab !== 'effective';
  const { data, failed, retry } = useEditableSettings(api, loadEditable);
  return (
    <Tabs.Root value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
      <Tabs.List
        aria-label="Settings category"
        className="mx-6 flex shrink-0 flex-wrap gap-1 border-b border-line pb-3"
      >
        <Tabs.Trigger ref={initialTrigger} value="voice" className={tabStyle}>
          Voice
        </Tabs.Trigger>
        <Category value="approvals">Approvals</Category>
        <Category value="sounds">Sounds</Category>
        {device && <Category value="device">Device</Category>}
        <Category value="unlock">Unlock more</Category>
        <Tabs.Trigger value="effective" className={tabStyle}>
          Effective configuration
        </Tabs.Trigger>
      </Tabs.List>
      <Tabs.Content className={panelStyle} value="effective">
        <EffectiveConfiguration api={api} />
      </Tabs.Content>
      {data ? (
        <>
          <Tabs.Content forceMount className={panelStyle} value="voice">
            <LiveOptions initial={data.live} api={api} env={env} />
          </Tabs.Content>
          <Tabs.Content forceMount className={panelStyle} value="approvals">
            <ApprovalOptions initial={data.mode} api={api} env={env} />
          </Tabs.Content>
          <Tabs.Content forceMount className={panelStyle} value="sounds">
            <EarconOptions initial={data.earcons} api={api} env={env} active={tab === 'sounds'} />
          </Tabs.Content>
          <Tabs.Content className={panelStyle} value="unlock">
            <UnlockOptions api={api} env={env} />
          </Tabs.Content>
          {device && (
            <Tabs.Content className={panelStyle} value="device">
              <DeviceOptions {...device} env={env} />
            </Tabs.Content>
          )}
        </>
      ) : (
        loadEditable && <SettingsLoad failed={failed} retry={retry} />
      )}
    </Tabs.Root>
  );
}
function SettingsLoad({ failed, retry }: { failed: boolean; retry: () => void }) {
  return failed ? (
    <div className="space-y-3 p-6">
      <p role="alert" className="text-sm text-bad">
        Settings could not be loaded.
      </p>
      <Button onClick={retry}>Try again</Button>
    </div>
  ) : (
    <p role="status" className="p-6 text-sm text-muted">
      Loading settings…
    </p>
  );
}

export function SettingsDialog({
  open,
  close,
  api,
  env,
  device,
  restoreFocus,
}: SettingsPorts & {
  open: boolean;
  close: () => void;
  restoreFocus: () => void;
}) {
  const initialTrigger = useRef<HTMLButtonElement>(null);
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            initialTrigger.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            restoreFocus();
          }}
          className="fixed inset-x-0 bottom-0 z-50 flex h-[90dvh] w-full flex-col overflow-hidden rounded-t-2xl bg-raise text-ink shadow-xl outline-none sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:max-h-[min(85dvh,760px)] sm:w-[min(36rem,94vw)] sm:-translate-1/2 sm:rounded-2xl"
        >
          <div className="flex shrink-0 items-center justify-between gap-4 px-6 py-4">
            <Dialog.Title className="text-lg font-semibold">Settings</Dialog.Title>
            <Dialog.Close asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-9 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
                aria-label="Close settings"
              >
                <X className="size-5" />
              </Button>
            </Dialog.Close>
          </div>
          <SettingsContent api={api} env={env} device={device} initialTrigger={initialTrigger} />
          <div className="shrink-0 border-t border-line px-6">
            <a
              href="/settings/secrets"
              className="inline-flex min-h-11 items-center gap-2 text-sm text-accent underline underline-offset-4"
            >
              <KeyRound aria-hidden="true" className="size-4" /> Manage keys
            </a>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
