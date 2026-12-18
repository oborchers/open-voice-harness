import { useEffect, useState } from 'react';
import type { ConversationUsage, ConversationUsageGroup } from '@ovh/core/contracts';
import { ApiError } from '../platform/api';
import { SideArea } from './side-area';
import type { Ports } from './hooks';
import { money, roundedMoney } from './usage-display';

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

/** One amount, rounded. Tapping it shows the exact value below, tapping again hides it. */
function Amount({ label, value, large }: { label: string; value: number; large?: boolean }) {
  const [exact, setExact] = useState(false);
  const rounded = roundedMoney(value);
  const precise = money(value);
  return (
    <div className="border-b border-line last:border-b-0">
      <button
        type="button"
        aria-expanded={exact}
        aria-label={`${label}, exact value`}
        onClick={() => setExact((open) => !open)}
        className="flex min-h-14 w-full items-center justify-between gap-3 py-2 text-left"
      >
        <span className={large ? 'text-lg font-semibold' : 'text-lg text-muted'}>{label}</span>
        <span
          className={
            large ? 'text-3xl font-semibold tabular-nums' : 'text-xl font-medium tabular-nums'
          }
        >
          {rounded}
        </span>
      </button>
      {exact && <p className="text-muted pb-2 text-right tabular-nums">{precise}</p>}
    </div>
  );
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
        {amount === null || amount === undefined ? (
          <p className="text-3xl font-semibold">Unavailable</p>
        ) : (
          <Amount label="Total" value={amount} large />
        )}
      </div>
      {lines.length > 0 && (
        <div role="list" aria-label="Cost lines">
          {lines.map(([line, value]) => (
            <div role="listitem" key={line}>
              <Amount label={line} value={value} />
            </div>
          ))}
        </div>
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
