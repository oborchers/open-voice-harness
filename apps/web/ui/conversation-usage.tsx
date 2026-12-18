import { Coins } from 'lucide-react';
import { Popover } from 'radix-ui';
import { Fragment, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import type { ConversationUsage, ConversationUsageGroup } from '@ovh/core/contracts';
import { ApiError } from '../platform/api';
import { Button } from './button';
import type { Ports } from './hooks';
import { money } from './usage-display';

interface Reading {
  usage?: ConversationUsage | undefined;
  failed: boolean;
  observedAt?: number;
}

function useConversationUsage({ api, env }: Ports, id: string, calling: boolean, revision: string) {
  const [reading, setReading] = useState<Reading>({ failed: false });
  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (pending || !env.pageVisible()) return;
      pending = true;
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
        const usage = await api.conversationUsage(id, signal);
        if (!controller.signal.aborted)
          setReading({ usage, failed: false, observedAt: Date.now() });
      } catch (error) {
        if (!controller.signal.aborted) {
          const denied = error instanceof ApiError && [401, 403, 404].includes(error.status);
          setReading((previous) => ({ usage: denied ? undefined : previous.usage, failed: true }));
        }
      } finally {
        pending = false;
      }
    };
    void refresh();
    const update = () => void refresh();
    const unwatch = env.watchPage(update);
    const stop = env.every(calling ? 5000 : 20000, update);
    return () => {
      controller.abort();
      stop();
      unwatch();
    };
  }, [api, env, id, calling, revision]);
  return reading;
}

type CostLine = 'Voice' | 'Text' | 'Web search';
const lineOf: Record<ConversationUsageGroup['source'], CostLine> = {
  voice: 'Voice',
  reasoning: 'Voice',
  text: 'Text',
  summary: 'Text',
  title: 'Text',
  builtin: 'Text',
  agent: 'Text',
  tool: 'Web search',
};
const lineOrder: CostLine[] = ['Voice', 'Text', 'Web search'];

/** Direct costs by line. A line without a priced amount is left out. */
function costLines({ costs }: ConversationUsage): [CostLine, number][] {
  const sums = new Map<CostLine, number>();
  for (const group of costs.totals) {
    if (group.payer !== 'operator' || !group.pricedSamples) continue;
    const line = lineOf[group.source] ?? 'Text';
    sums.set(line, (sums.get(line) ?? 0) + group.reportedUsd + group.estimatedUsd);
  }
  return lineOrder.flatMap((line) => (sums.has(line) ? [[line, sums.get(line)!] as const] : []));
}

function CostDetails({ usage, failed }: Reading) {
  if (!usage)
    return (
      <p className="text-muted">
        {failed ? 'Call cost is unavailable. Reconnecting automatically.' : 'Loading call cost…'}
      </p>
    );
  const amount = usage.costs.knownUsd;
  const lines = costLines(usage);
  return (
    <>
      <p className="text-2xl font-semibold tabular-nums" aria-label="Total cost">
        {amount === null || amount === undefined ? 'Unavailable' : money(amount)}
      </p>
      {failed && <p className="text-muted">Last available reading</p>}
      {lines.length > 0 && (
        <dl
          aria-label="Cost lines"
          className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 tabular-nums"
        >
          {lines.map(([line, value]) => (
            <Fragment key={line}>
              <dt className="text-muted">{line}</dt>
              <dd>{money(value)}</dd>
            </Fragment>
          ))}
        </dl>
      )}
    </>
  );
}

export function ConversationDetails({
  ports,
  id,
  calling,
  revision,
  compact = false,
  open,
  onOpenChange,
  trigger,
}: {
  ports: Ports;
  id: string;
  calling: boolean;
  revision: string;
  /** An icon alone, for a row that has no room for words. */
  compact?: boolean;
  /** Replaces the button, for a place that has its own control. */
  trigger?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const reading = useConversationUsage(ports, id, calling, revision);
  return (
    <Popover.Root
      {...(open === undefined ? {} : { open })}
      {...(onOpenChange ? { onOpenChange } : {})}
    >
      <Popover.Trigger asChild>
        {trigger ?? (
          <Button
            size={compact ? 'icon' : 'sm'}
            variant="ghost"
            className="shrink-0 text-muted focus-visible:outline-2 focus-visible:outline-accent"
            aria-label="Call cost"
            title="Call cost"
          >
            <Coins className="size-4" aria-hidden="true" />
            {!compact && <span aria-hidden="true">Call cost</span>}
          </Button>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={6}
          collisionPadding={12}
          aria-label="Call cost"
          className="z-[60] max-h-[min(26rem,70dvh)] w-[min(24rem,calc(100vw-1.5rem))] space-y-2 overflow-auto rounded-2xl border border-line bg-raise p-4 text-sm text-ink shadow-lg"
        >
          <h2 className="font-semibold">Call cost</h2>
          <CostDetails {...reading} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
