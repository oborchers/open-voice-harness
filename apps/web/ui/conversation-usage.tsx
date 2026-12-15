import { ChevronDown } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { ConversationUsage, ConversationUsageGroup } from '@ovh/core/contracts';
import { ApiError } from '../platform/api';
import { clockDuration, useElapsedSeconds } from './active-call';
import type { Ports } from './hooks';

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

const usd = new Intl.NumberFormat(undefined, {
  style: 'currency',
  currency: 'USD',
  currencyDisplay: 'code',
  maximumFractionDigits: 6,
});
const units = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });

function money(value: number): string {
  return value > 0 && value < 0.000001 ? `< ${usd.format(0.000001)}` : usd.format(value);
}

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
const gaps: Record<string, string> = {
  final_connection_usage_unconfirmed: 'Final connection usage missing',
  amount_unavailable: 'Price unavailable',
  payer_unknown: 'Payer unknown',
  model_usage_unconfirmed: 'Model usage missing',
  hosted_tool_amount_unavailable: 'Hosted tool price unavailable',
  summary_usage_unconfirmed: 'Summary usage missing',
  summary_model_rate_unavailable: 'Summary model price unavailable',
  tool_usage_unconfirmed: 'Tool usage missing',
  tool_amount_unavailable: 'Tool price unavailable',
  token_pricing_incomplete: 'Some tokens have no confirmed price',
  standby_usage_unavailable: 'Standby usage unavailable',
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
            {gaps[gap] ?? 'Cost evidence missing'}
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

export function ConversationUsagePanel({
  ports,
  id,
  calling,
  revision,
}: {
  ports: Ports;
  id: string;
  calling: boolean;
  revision: string;
}) {
  const reading = useConversationUsage(ports, id, calling, revision);
  const usage = reading.usage;
  const amount = usage?.costs.knownUsd;
  const elapsed = useElapsedSeconds(
    ports.env,
    usage?.time.active && !reading.failed ? reading.observedAt : undefined,
  );
  return (
    <details className="group shrink-0 border-b border-line px-4 text-sm">
      <summary className="mx-auto grid min-h-11 max-w-3xl cursor-pointer list-none grid-cols-[minmax(0,1fr)_auto] items-start gap-3 py-1.5 focus-visible:outline-2 focus-visible:outline-accent">
        <span className="flex min-h-8 flex-wrap items-center gap-x-3">
          <span className="font-medium">Conversation usage</span>
          {usage && (
            <>
              <span className="text-muted tabular-nums">
                Total call time {duration(usage.time, elapsed)}
              </span>
              <span className="text-muted tabular-nums">
                {amount === null || amount === undefined
                  ? 'Direct cost unavailable'
                  : `Estimated direct cost ${money(amount)}`}
                {!usage.costs.complete && amount != null ? ' (partial)' : ''}
              </span>
            </>
          )}
          {reading.failed && (
            <span className="text-muted">{usage ? 'Last available reading' : 'Unavailable'}</span>
          )}
        </span>
        <ChevronDown className="mt-2 size-4 text-muted group-open:rotate-180" aria-hidden="true" />
      </summary>
      <div
        role="region"
        aria-label="Usage breakdown"
        tabIndex={0}
        className="mx-auto max-h-[26dvh] max-w-3xl overflow-auto pb-2 text-muted focus-visible:outline-2 focus-visible:outline-accent"
      >
        <UsageDetails {...reading} />
      </div>
    </details>
  );
}
