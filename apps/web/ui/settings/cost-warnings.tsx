import { useId, useState } from 'react';
import type { CostWarningPeriod, CostWarningPreferences, CostWarnings } from '@ovh/core/contracts';
import { ApiError } from '../../platform/api';
import { Button } from '../button';
import { warningLabel, useCostWarnings } from '../cost-warnings';
import type { Ports } from '../hooks';
import { useSaveStatus } from '../settings-status';
import { money, usageGaps } from '../usage-display';
import { LoadResult } from './loaded';

const fields = [
  { key: 'dailyUsd', label: 'Daily warning (USD)' },
  { key: 'monthlyUsd', label: 'Monthly warning (USD)' },
] as const;

const inputStyle =
  'min-h-11 w-full rounded-lg border border-muted/70 bg-raise px-3 text-base tabular-nums text-ink placeholder:text-muted focus-visible:outline-2 focus-visible:outline-accent';
const timeZones = new Set(['UTC', ...Intl.supportedValuesOf('timeZone')]);

type Draft = Partial<Record<keyof CostWarningPreferences, string>>;

function CostWarningForm({
  ports: { api, env },
  preferences,
  replace,
  available,
}: {
  ports: Ports;
  preferences: CostWarningPreferences;
  replace: (value: CostWarnings) => void;
  available: boolean;
}) {
  const id = useId();
  const [draft, setDraft] = useState<Draft>({});
  const status = useSaveStatus(env, (error) =>
    error instanceof ApiError && error.status === 400
      ? 'Enter a named time zone and use positive amounts for warnings.'
      : 'Cost warnings could not be saved. Try again.',
  );
  const value = (key: keyof CostWarningPreferences) => draft[key] ?? String(preferences[key] ?? '');
  const dirty =
    !available ||
    Object.entries(draft).some(
      ([key, text]) => text !== String(preferences[key as keyof CostWarningPreferences] ?? ''),
    );
  const save = () =>
    status.run(async () => {
      const input: CostWarningPreferences = { timeZone: value('timeZone').trim() };
      for (const { key } of fields) {
        const amount = value(key);
        if (amount !== '') input[key] = Number(amount);
      }
      replace(await api.saveCostWarnings(input));
      setDraft({});
    });
  return (
    <form
      className="space-y-3"
      aria-label="Cost warning preferences"
      onSubmit={(event) => {
        event.preventDefault();
        if (dirty && !status.busy) void save();
      }}
    >
      <p className="text-sm text-muted" id={`${id}-detail`}>
        Leave either amount blank to turn its warning off. Warnings let calls and other work
        continue.
      </p>
      <CostWarningFields
        id={id}
        busy={status.busy}
        value={value}
        change={(key, text) => setDraft((current) => ({ ...current, [key]: text }))}
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button
          type="submit"
          variant="primary"
          className="h-auto min-h-11 max-w-full whitespace-normal text-center"
          disabled={!dirty || status.busy}
        >
          Save cost warnings
        </Button>
        <p
          role={status.failed ? 'alert' : 'status'}
          className={status.failed ? 'text-sm text-bad' : 'text-sm text-muted'}
        >
          {status.notice}
        </p>
      </div>
    </form>
  );
}

function CostWarningFields({
  id,
  busy,
  value,
  change,
}: {
  id: string;
  busy: boolean;
  value: (key: keyof CostWarningPreferences) => string;
  change: (key: keyof CostWarningPreferences, text: string) => void;
}) {
  return (
    <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
      {fields.map(({ key, label }) => (
        <label key={key} className="space-y-1.5 text-sm font-medium">
          <span className="block">{label}</span>
          <input
            type="number"
            inputMode="decimal"
            step="any"
            min={0}
            aria-describedby={`${id}-detail`}
            placeholder="Off"
            value={value(key)}
            onChange={(event) => change(key, event.currentTarget.value)}
            className={inputStyle}
          />
        </label>
      ))}
      <label className="space-y-1.5 text-sm font-medium">
        <span className="block">Time zone</span>
        <input
          required
          spellCheck={false}
          list={`${id}-zones`}
          aria-describedby={`${id}-time-detail`}
          value={value('timeZone')}
          onChange={(event) => change('timeZone', event.currentTarget.value)}
          className={inputStyle}
        />
      </label>
      <datalist id={`${id}-zones`}>
        {[...timeZones].map((zone) => (
          <option key={zone} value={zone} />
        ))}
      </datalist>
      <p id={`${id}-time-detail`} className="text-sm text-muted sm:col-span-2">
        Both periods use this time zone on every device. Enter a name such as Europe/Berlin.
      </p>
    </fieldset>
  );
}

function CostPeriod({
  period,
  coverageSince,
  date,
}: {
  period: CostWarningPeriod;
  coverageSince: string;
  date: Intl.DateTimeFormat;
}) {
  const { estimatedUsd, reportedUsd, externalSamples, thresholdUsd, missing } = period;
  const known =
    estimatedUsd === null && reportedUsd === null ? null : (estimatedUsd ?? 0) + (reportedUsd ?? 0);
  return (
    <section className="min-w-0 space-y-2 border-t border-line pt-3 text-sm">
      <h4 className="font-medium">{period.period === 'day' ? 'Today' : 'This month'}</h4>
      <p className="text-muted">Resets {date.format(new Date(period.until))}</p>
      <p className={period.reached ? 'font-medium text-warn' : 'text-muted'}>
        {thresholdUsd === null
          ? `${warningLabel[period.period]} warning off`
          : `${warningLabel[period.period]} warning at ${money(thresholdUsd)}${period.reached ? ' (reached)' : ''}`}
      </p>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 tabular-nums">
        <dt>Known direct cost</dt>
        <dd className="text-right wrap-anywhere">
          {known === null ? 'No amount recorded' : money(known)}
        </dd>
        <dt>Provider-reported</dt>
        <dd className="text-right wrap-anywhere">
          {reportedUsd === null ? 'None recorded' : money(reportedUsd)}
        </dd>
        <dt>Estimated</dt>
        <dd className="text-right wrap-anywhere">
          {estimatedUsd === null ? 'None recorded' : money(estimatedUsd)}
        </dd>
      </dl>
      {coverageSince > period.from && <p>Recording started after this period began.</p>}
      {Object.keys(missing).length > 0 && (
        <ul aria-label="Missing cost evidence" className="space-y-1 text-warn">
          {Object.entries(missing).map(([reason, count]) => (
            <li key={reason}>
              {usageGaps[reason] ?? 'Cost evidence missing'} ({count})
            </li>
          ))}
        </ul>
      )}
      {externalSamples > 0 && (
        <p className="text-muted">Billed separately by agents ({externalSamples})</p>
      )}
    </section>
  );
}

function CostReport({ report }: { report: CostWarnings }) {
  const date = new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: report.preferences.timeZone,
  });
  return (
    <section className="space-y-3">
      <h3 className="font-medium">Recorded usage</h3>
      <p className="text-sm text-muted">
        Warning settings apply to this installation. Amounts come from the active runtime database.
      </p>
      <p className="text-sm text-muted">
        Recording started {date.format(new Date(report.coverageSince))}. Provider invoices may
        differ from these amounts.
      </p>
      <div className="grid gap-5 sm:grid-cols-2">
        {report.periods.map((period) => (
          <CostPeriod
            key={period.period}
            period={period}
            coverageSince={report.coverageSince}
            date={date}
          />
        ))}
      </div>
    </section>
  );
}

export function CostWarningSettings({ ports, signIn }: { ports: Ports; signIn: string }) {
  const reading = useCostWarnings(ports, true, true);
  const state = {
    data: reading.data?.value,
    error: reading.data ? undefined : reading.failed,
    refetch: reading.reload,
  };
  return (
    <LoadResult state={state} signIn={signIn}>
      {(report) => (
        <div className="space-y-7">
          {!report.preferencesAvailable && (
            <p role="alert" className="text-sm text-bad">
              Saved cost warnings could not be read. Save new settings to restore warnings.
            </p>
          )}
          <CostWarningForm
            ports={ports}
            preferences={report.preferences}
            replace={reading.replace}
            available={report.preferencesAvailable}
          />
          {reading.failed && (
            <div className="flex flex-wrap items-center gap-2 text-sm text-warn">
              <p role="status">Showing the last available cost report.</p>
              <Button onClick={reading.reload}>Try again</Button>
            </div>
          )}
          <CostReport report={report} />
        </div>
      )}
    </LoadResult>
  );
}
