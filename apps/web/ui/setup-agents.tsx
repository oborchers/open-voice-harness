import { useEffect, useRef } from 'react';
import { Button } from './button';
import type { Ports } from './hooks';
import { pathOf } from './settings/pages';
import { UnlockPanel } from './unlock';
import { UnlockAgents } from './unlock-agents';

export function SetupAgents({ ports, finish }: { ports: Ports; finish: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <section aria-labelledby="setup-agents" className="min-h-0 flex-1 overflow-y-auto scroll-pb-36">
      <div className="mx-auto max-w-2xl px-5 pt-6 sm:px-8 sm:pt-12">
        <h1 id="setup-agents" ref={heading} tabIndex={-1} className="w-fit text-2xl font-semibold">
          Add your coding agents
        </h1>
        <p className="mt-2 text-sm text-muted">
          Optional. Connect a coding agent from the computer running Open Voice Harness to use it in
          future calls.
        </p>
        <div className="mt-5">
          <UnlockPanel
            api={ports.api}
            openKeys={() => ports.env.route.go(pathOf('api-keys'))}
            readOnly={
              <p className="text-sm text-muted">
                Open the server’s local address to add agents in Settings.
              </p>
            }
            showFile={false}
            actions={(settings, busy) => (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <Button disabled={busy} onClick={finish}>
                  {settings?.agents.some(({ configured }) => configured === 'unlock')
                    ? 'Done'
                    : 'Skip'}
                </Button>
                <p className="text-sm text-muted">You can add agents later in Settings.</p>
              </div>
            )}
          >
            {(settings, unlock) => <UnlockAgents settings={settings} unlock={unlock} onboarding />}
          </UnlockPanel>
        </div>
      </div>
    </section>
  );
}
