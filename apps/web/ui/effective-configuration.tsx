import { useEffect, useState } from 'react';
import type { BrowserEffectiveConfig, EffectiveSetting } from '@ovh/core/contracts';
import { ApiError, type Api } from '../platform/api';
import { Button } from './button';

type LoadState =
  | { status: 'loading' | 'failed' | 'signed-out' }
  | { status: 'ready'; config: BrowserEffectiveConfig };

function useEffectiveConfig(api: Api) {
  const [state, setState] = useState<LoadState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    void api.effectiveConfig().then(
      (config) => {
        if (current) setState({ status: 'ready', config });
      },
      (error: unknown) => {
        if (current)
          setState({
            status: error instanceof ApiError && error.status === 401 ? 'signed-out' : 'failed',
          });
      },
    );
    return () => {
      current = false;
    };
  }, [api, attempt]);

  return {
    state,
    retry: () => {
      setState({ status: 'loading' });
      setAttempt((previous) => previous + 1);
    },
  };
}

const sourceLabel = {
  defaults: 'Default',
  profile: 'Profile',
  'project-profile': 'Project profile',
  unlock: 'unlock.toml',
  'browser-settings': 'Browser settings',
  environment: 'Environment',
  global: 'Global configuration',
  project: 'Project configuration',
  'command-line': 'Command line',
  listener: 'Runtime listener',
} satisfies Record<EffectiveSetting['source'], string>;

const settingValue = (value: EffectiveSetting['value']) =>
  typeof value === 'boolean' ? (value ? 'On' : 'Off') : value;

function ConfigurationSection({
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
                {sourceLabel[source]}
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function EffectiveConfiguration({ api }: { api: Api }) {
  const { state, retry } = useEffectiveConfig(api);
  return (
    <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
      <div>
        <h3 className="font-semibold">Effective configuration</h3>
        <p className="mt-1 text-sm text-muted">
          Read-only values in effect for the next conversation, with their sources.
        </p>
      </div>
      {state.status === 'ready' ? (
        state.config.sections.map(({ title, settings }) => (
          <ConfigurationSection
            key={title}
            title={title}
            settings={
              title === 'Voice' ? [...Object.values(state.config.voice), ...settings] : settings
            }
          />
        ))
      ) : state.status === 'loading' ? (
        <p role="status" className="text-sm text-muted">
          Loading configuration…
        </p>
      ) : state.status === 'signed-out' ? (
        <a
          href="/auth/login"
          className="inline-flex min-h-11 items-center text-sm text-accent underline underline-offset-4"
        >
          Sign in to view the configuration
        </a>
      ) : (
        <div className="space-y-3">
          <p role="alert" className="text-sm text-bad">
            Configuration could not be loaded.
          </p>
          <Button onClick={retry}>Try again</Button>
        </div>
      )}
    </div>
  );
}
