import { Fragment, useEffect, useState } from 'react';
import type { ConversationUsage, ConversationUsageGroup } from '@ovh/core/contracts';
import { ApiError } from '../platform/api';
import { SideArea } from './side-area';
import type { Ports } from './hooks';
import { money } from './usage-display';

interface Reading {
  usage?: ConversationUsage | undefined;
  failed: boolean;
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
        if (!controller.signal.aborted) setReading({ usage, failed: false });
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
      <div role="group" aria-label="Total cost">
        <p className="text-2xl font-semibold tabular-nums">
          {amount === null || amount === undefined ? 'Unavailable' : money(amount)}
        </p>
      </div>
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
      {failed && <p className="text-muted">Last available reading</p>}
    </>
  );
}

/** Usage is a side area like Inbox and Tasks: the total price and its lines. */
export function UsageArea({
  ports,
  id,
  calling,
  revision,
  narrow,
  close,
}: {
  ports: Ports;
  id: string;
  calling: boolean;
  revision: string;
  narrow: boolean;
  close: () => void;
}) {
  const reading = useConversationUsage(ports, id, calling, revision);
  return (
    <SideArea title="Call cost" narrow={narrow} close={close}>
      <div className="space-y-2 text-sm">
        <CostDetails {...reading} />
      </div>
    </SideArea>
  );
}
