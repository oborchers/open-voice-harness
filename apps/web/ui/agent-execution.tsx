import { ChevronDown } from 'lucide-react';
import { Popover } from 'radix-ui';
import type { AgentExecutionChoice } from '@ovh/core/contracts';
import { executionRouteLabel } from '../state/agent-execution';

export function AgentExecution({ agents }: { agents: AgentExecutionChoice[] }) {
  return (
    <>
      <Popover.Trigger
        type="button"
        className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-full px-2 text-sm font-medium text-muted hover:bg-soft hover:text-ink focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:min-h-11"
      >
        Agent routes
        <ChevronDown className="size-4" aria-hidden="true" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="center"
          sideOffset={8}
          collisionPadding={16}
          aria-label="Agent execution routes"
          className="z-[60] max-h-[var(--radix-popover-content-available-height)] w-[min(21rem,calc(100vw-2rem))] space-y-3 overflow-y-auto rounded-2xl bg-raise p-4 text-ink shadow-lg"
        >
          <dl className="divide-y divide-line">
            {agents.map(({ name, executionRoute }) => (
              <div key={name} className="py-2 first:pt-0 last:pb-0">
                <dt className="text-sm font-medium [overflow-wrap:anywhere]">{name}</dt>
                <dd className="text-xs text-muted">{executionRouteLabel[executionRoute]}</dd>
              </div>
            ))}
          </dl>
          {agents.some(({ executionRoute }) => executionRoute === 'agent_managed') && (
            <p className="border-t border-line pt-3 text-xs text-muted">
              Access is managed outside OVH and may still incur charges.
            </p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </>
  );
}
