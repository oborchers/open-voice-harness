import { useQuery } from '@tanstack/react-query';
import type { EffectiveSetting } from '@ovh/core/contracts';
import { ApiError, type Api } from '../platform/api';
import { Button } from './button';
import { settingSource } from './setting-source';
import { settingsQueries } from './settings-queries';

const settingValue = (value: EffectiveSetting['value']) =>
  typeof value === 'boolean' ? (value ? 'On' : 'Off') : value;

export function ConfigurationSection({
  title,
  settings,
}: {
  title: string;
  settings: readonly EffectiveSetting[];
}) {
  return (
    <section>
      <h4 className="mb-1 text-sm font-semibold">{title}</h4>
      <dl className="divide-y divide-line border-y border-line text-sm">
        {settings.map(({ label, value, source }, index) => (
          <div
            key={`${label}:${index}`}
            className="grid min-w-0 grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-4 py-2.5 [overflow-wrap:anywhere]"
          >
            <dt className="text-muted">{label}</dt>
            <dd>
              <span className="block font-medium tabular-nums">{settingValue(value)}</span>
              <span className="block text-xs text-muted">
                <span className="sr-only">Source: </span>
                {source === 'defaults' ? 'Default' : settingSource(source)}
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function EffectiveConfiguration({ api, signIn }: { api: Api; signIn: string }) {
  const { data, error, refetch } = useQuery(settingsQueries.effective(api));
  const signedOut = error instanceof ApiError && error.status === 401;
  return (
    <div className="space-y-5">
      <h3 className="sr-only">Effective configuration</h3>
      {data && !signedOut ? (
        data.sections.map(({ title, settings }) => (
          <ConfigurationSection
            key={title}
            title={title}
            settings={title === 'Voice' ? [...Object.values(data.voice), ...settings] : settings}
          />
        ))
      ) : signedOut ? (
        <a
          href={signIn}
          className="inline-flex min-h-11 items-center text-sm text-accent underline underline-offset-4"
        >
          Sign in to view the configuration
        </a>
      ) : error ? (
        <div className="space-y-3">
          <p role="alert" className="text-sm text-bad">
            Configuration could not be loaded.
          </p>
          <Button onClick={() => void refetch()}>Try again</Button>
        </div>
      ) : (
        <p role="status" className="text-sm text-muted">
          Loading configuration…
        </p>
      )}
    </div>
  );
}
