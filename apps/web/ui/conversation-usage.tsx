import { useEffect, useState } from 'react';
import type { ConversationUsage, ConversationUsageGroup } from '@ovh/core/contracts';
import { ApiError } from '../platform/api';
import { SideArea } from './side-area';
import { clockDuration, useElapsedSeconds } from './active-call';
import type { Ports } from './hooks';
import { money, usageGaps } from './usage-display';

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

const units = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });

function duration({ complete, durationMs }: ConversationUsage['time'], elapsed: number): string {
  if (!complete && durationMs === 0) return 'Unavailable';
  return `${clockDuration(Math.floor(durationMs / 1000) + elapsed)}${complete ? '' : ' recorded'}`;
}

const sources = new Map([
  ['voice', 'Voice'],
  ['reasoning', 'Reasoning'],
  ['text', 'Text'],
  ['summary', 'Summary'],
  ['title', 'Conversation title'],
  ['builtin', 'Built-in agent'],
  ['tool', 'Tool'],
  ['agent', 'Agent'],
]);
const measures: Record<ConversationUsageGroup['measured'][number], string> = {
  requests: 'requests',
  credits: 'credits',
  seconds: 'provider seconds',
  inputTokens: 'input tokens',
  outputTokens: 'output tokens',
  totalTokens: 'total tokens',
};
const routes: Record<ConversationUsageGroup['executionRoute'], string> = {
  direct_model_api: 'Direct API billing',
  agent_managed: 'Billed separately by agent',
  unknown: 'Billing route unknown',
};

function UsageGroup({ group }: { group: ConversationUsageGroup }) {
  const { missing, source, payer, provider, model, transport, executionRoute, pricedSamples } =
    group;
  const identity = [provider, model, transport].filter(Boolean).join(' · ');
  const measured = Object.entries(measures)
    .filter(([field]) => group.measured.includes(field as keyof typeof measures))
    .map(([field, label]) => {
      const amount = group[field as keyof typeof measures];
      return `${units.format(amount)} ${amount === 1 ? label.slice(0, -1) : label}`;
    })
    .join(' · ');
  const basis = [
    group.priceSource ?? (group.priceVersion ? 'Adapter pricing' : ''),
    group.priceVersion,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <li className="space-y-0.5 border-t border-line py-2 wrap-anywhere">
      <p className="font-medium text-ink">
        {sources.get(source) ?? 'Other usage'} · {routes[executionRoute]}
      </p>
      {identity && <p>{identity}</p>}
      {measured && <p>{measured}</p>}
      {pricedSamples > 0 && (
        <p>
          {money(group.estimatedUsd + group.reportedUsd)} {basis || 'from recorded amounts'}
        </p>
      )}
      {payer !== 'external' &&
        Object.entries(missing).map(([gap, count]) => (
          <p key={gap}>
            {usageGaps[gap] ?? 'Cost evidence missing'}
            {count > 1 ? ` (${count})` : ''}
          </p>
        ))}
    </li>
  );
}

function UsageDetails({ usage, failed }: Reading) {
  if (!usage)
    return (
      <p>
        {failed
          ? 'Conversation usage is unavailable. Reconnecting automatically.'
          : 'Loading conversation usage…'}
      </p>
    );
  const { time, costs } = usage;
  const priority = (group: ConversationUsageGroup) =>
    group.payer === 'external' ? 2 : group.payer === 'operator' && group.pricedSamples ? 0 : 1;
  const groups = [...costs.totals].sort((a, b) => priority(a) - priority(b));
  return (
    <>
      {!time.complete && <p>Some call time could not be recovered.</p>}
      {!costs.complete && <p>Some direct costs are missing from the estimate.</p>}
      {groups.length > 0 && (
        <ul className="mt-2">
          {groups.map((group) => (
            <UsageGroup
              key={JSON.stringify([
                group.source,
                group.payer,
                group.executionRoute,
                group.provider,
                group.model,
                group.transport,
                group.priceVersion,
                group.priceSource,
              ])}
              group={group}
            />
          ))}
        </ul>
      )}
    </>
  );
}

/** The total first, then the three largest items. Everything else is under Details. */
function UsageSummary({ usage }: { usage: ConversationUsage }) {
  const total = usage.costs.knownUsd;
  const lines = usage.costs.totals
    .filter((group) => group.pricedSamples > 0)
    .map((group) => ({
      label: [sources.get(group.source) ?? 'Other usage', group.model].filter(Boolean).join(' · '),
      amount: group.estimatedUsd + group.reportedUsd,
    }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 3);
  return (
    <div>
      <p className="text-3xl font-semibold tabular-nums" aria-label="Total cost">
        {total === null || total === undefined ? 'Unavailable' : money(total)}
      </p>
      {lines.length > 0 && (
        <ul className="mt-2">
          {lines.map((line) => (
            <li
              key={line.label}
              className="flex justify-between gap-3 border-t border-line py-2 tabular-nums"
            >
              <span className="min-w-0 wrap-anywhere">{line.label}</span>
              <span className="shrink-0 font-medium">{money(line.amount)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function UsageTotals({ usage, elapsed }: { usage: ConversationUsage; elapsed: number }) {
  const amount = usage.costs.knownUsd;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 tabular-nums">
      <dt className="text-muted">All calls here</dt>
      <dd>{duration(usage.time, elapsed)}</dd>
      <dt className="text-muted">Direct cost</dt>
      <dd>
        {amount === null || amount === undefined
          ? 'Unavailable'
          : `Estimated ${money(amount)}${usage.costs.complete ? '' : ' (partial)'}`}
      </dd>
    </dl>
  );
}

/** Usage is a side area like Inbox and Tasks: time and direct cost of the conversation. */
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
  const usage = reading.usage;
  const elapsed = useElapsedSeconds(
    ports.env,
    usage?.time.active && !reading.failed ? reading.observedAt : undefined,
  );
  return (
    <SideArea title="Usage" narrow={narrow} close={close}>
      <div className="space-y-3 text-sm">
        {usage && <UsageSummary usage={usage} />}
        {reading.failed && (
          <p className="text-muted">{usage ? 'Last available reading' : 'Unavailable'}</p>
        )}
        {/* Totals first; the individual items only on request. */}
        <details className="group">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
            Details
          </summary>
          {usage && <UsageTotals usage={usage} elapsed={elapsed} />}
          <div
            role="region"
            aria-label="Usage breakdown"
            className="text-muted focus-visible:outline-2 focus-visible:outline-accent"
          >
            <UsageDetails {...reading} />
          </div>
        </details>
      </div>
    </SideArea>
  );
}
