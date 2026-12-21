import { useEffect, useId, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { CallLimits, CallLimitsInput } from '@ovh/core/contracts';
import type { Api } from '../../platform/api';
import type { BrowserEnv } from '../../platform/browser';
import { Button } from '../button';
import { settingSource } from '../setting-source';
import { useDraft } from '../settings-draft';
import { settingsQueries } from '../settings-queries';
import { useSaveStatus } from '../settings-status';
import { targetsCallLimits } from './pages';

const fields = [
  {
    key: 'safetyCloseAfterSeconds',
    label: 'End after inactivity (seconds)',
    detail:
      'Time without conversation activity. Speech, typed input and a reply reset the timer. Running work can extend it.',
  },
  {
    key: 'maxCallSeconds',
    label: 'Maximum call duration (seconds)',
    detail: 'Total elapsed time, including disconnects and reconnects.',
  },
] as const;

type Limit = (typeof fields)[number]['key'];

function draftOf(settings: CallLimits): Record<Limit, string> {
  const value = (key: Limit) =>
    settings[key].origin === 'browser-settings' ? String(settings[key].seconds) : '';
  return {
    safetyCloseAfterSeconds: value('safetyCloseAfterSeconds'),
    maxCallSeconds: value('maxCallSeconds'),
  };
}

function limitSource(origin: string) {
  if (origin === 'defaults') return 'Built-in default';
  if (origin === 'browser-settings') return 'Working folder settings';
  return settingSource(origin);
}

function LimitField({
  field,
  setting,
  value,
  change,
}: {
  field: (typeof fields)[number];
  setting: CallLimits[Limit];
  value: string;
  change: (value: string) => void;
}) {
  const id = useId();
  return (
    <div className="space-y-2 border-t border-line pt-4">
      <label htmlFor={id} className="block text-sm font-medium">
        {field.label}
      </label>
      <p id={`${id}-detail`} className="text-sm text-muted">
        {field.detail}
      </p>
      <input
        id={id}
        aria-describedby={`${id}-detail ${id}-effective`}
        type="number"
        inputMode="decimal"
        min={0}
        max={86400}
        step="any"
        value={value}
        placeholder={String(setting.inheritedSeconds)}
        onChange={(event) => change(event.currentTarget.value)}
        className="min-h-11 w-full rounded-lg border border-line bg-raise px-3 text-base tabular-nums text-ink focus-visible:outline-2 focus-visible:outline-accent sm:w-44"
      />
      <p id={`${id}-effective`} className="text-sm text-muted">
        Next call: {setting.seconds === 0 ? 'Off' : `${setting.seconds} s`}
        {' · '}
        {limitSource(setting.origin)}
      </p>
    </div>
  );
}

export function CallLimitOptions({
  settings,
  api,
  env,
}: {
  settings: CallLimits;
  api: Api;
  env: BrowserEnv;
}) {
  const client = useQueryClient();
  const saved = draftOf(settings);
  const { value: draft, dirty, change, reset } = useDraft(saved);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusLimits = targetsCallLimits(env.route.search());
  useEffect(() => {
    if (focusLimits) return env.later(() => heading.current?.focus());
  }, [env, focusLimits]);
  const status = useSaveStatus(env, 'Call time limits could not be saved. Try again.');
  const hasOverride = fields.some(({ key }) => saved[key] !== '');
  const save = (useInherited = false) =>
    status.run(async () => {
      const input: CallLimitsInput = {};
      if (!useInherited)
        for (const { key } of fields) if (draft[key] !== '') input[key] = Number(draft[key]);
      const next = await api.saveCallLimits(input);
      client.setQueryData(settingsQueries.callLimits(api).queryKey, next);
      reset();
    });
  return (
    <form
      aria-labelledby="call-time-limits-heading"
      className="mt-8 space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (dirty && !status.busy) void save();
      }}
    >
      <div className="space-y-2">
        <h3 ref={heading} id="call-time-limits-heading" tabIndex={-1} className="font-medium">
          Call time limits
        </h3>
        <p className="text-sm text-muted">
          These limits apply to the next call for this working folder across browsers. Enter 0 to
          turn a limit off or leave the field blank to inherit it.
        </p>
      </div>
      <fieldset disabled={status.busy} className="space-y-4">
        {fields.map((field) => (
          <LimitField
            key={field.key}
            field={field}
            setting={settings[field.key]}
            value={draft[field.key]}
            change={(value) => change({ [field.key]: value })}
          />
        ))}
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={!dirty || status.busy}>
          Save call time limits
        </Button>
        <Button onClick={() => void save(true)} disabled={!hasOverride || status.busy}>
          Use inherited limits
        </Button>
      </div>
      <p
        role={status.failed ? 'alert' : 'status'}
        className={status.failed ? 'text-sm text-bad' : 'text-sm text-muted'}
      >
        {status.notice}
      </p>
    </form>
  );
}
