import { useState } from 'react';
import type { LiveSettings, LiveSettingsInput } from '@ovh/core/contracts';
import type { Api } from '../platform/api';
import type { BrowserEnv } from '../platform/browser';
import { LiveDetectionSettings } from './live-detection-settings';
import { SettingSelect } from './setting-select';
import { SettingsFooter, useSaveStatus } from './settings-status';

function useLiveOptions(initial: LiveSettings, api: Api, env: BrowserEnv) {
  const [settings, setSettings] = useState(initial);
  const status = useSaveStatus(env, 'Voice settings could not be saved. Try again.');
  const save = (value: LiveSettingsInput) =>
    status.run(async () => {
      const overrides = Object.fromEntries(
        Object.entries(value).filter(
          ([key, current]) => current !== settings.defaults[key as keyof LiveSettingsInput],
        ),
      );
      setSettings(await api.saveLiveSettings(overrides));
    });
  return {
    settings,
    status,
    update: (patch: LiveSettingsInput) => void save({ ...settings.values, ...patch }),
    reset: () => void save({}),
    provider: (adapter: string) => {
      const next = settings.catalog.find((item) => item.adapter === adapter)!;
      void save({
        adapter: next.adapter,
        ...(next.models[0] ? { model: next.models[0] } : {}),
        ...(next.voices[0] ? { voice: next.voices[0] } : {}),
        transport: next.transports[0]!,
        ...(next.interruptionSources?.length
          ? { interruptionSource: next.interruptionSources[0]! }
          : {}),
      });
    },
  };
}
function Advanced({ state }: { state: ReturnType<typeof useLiveOptions> }) {
  const { settings, status, update } = state;
  const options = settings.catalog.find(
    (item) => item.adapter === settings.values.adapter,
  )!.transports;
  return (
    <details className="text-sm">
      <summary className="min-h-11 cursor-pointer py-3 font-medium">Advanced</summary>
      <div className="space-y-4 pb-2">
        <SettingSelect
          label="Transport"
          value={settings.values.transport!}
          options={options.map((value) => ({ value }))}
          change={(transport) => update({ transport: transport as 'webrtc' | 'websocket' })}
          disabled={status.busy}
        />
        <LiveDetectionSettings settings={settings} update={update} disabled={status.busy} />
        <div>
          <h4 className="mb-2 text-xs font-medium text-muted">Where these settings come from</h4>
          <dl className="grid grid-cols-2 gap-3 text-xs text-muted">
            {Object.entries(settings.origins).map(([key, source]) => (
              <div key={key}>
                <dt className="capitalize">{key}</dt>
                <dd className="break-words">
                  {source === 'browser-settings' ? 'Saved in Settings' : source}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </details>
  );
}
export function LiveOptions({
  initial,
  api,
  env,
}: {
  initial: LiveSettings;
  api: Api;
  env: BrowserEnv;
}) {
  const state = useLiveOptions(initial, api, env);
  const { settings, status, update, provider, reset } = state;
  const catalog = settings.catalog.find((item) => item.adapter === settings.values.adapter)!;
  return (
    <section aria-labelledby="live-settings-heading" className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
        <div>
          <h3 id="live-settings-heading" className="font-medium">
            Voice and model
          </h3>
          <p className="mt-1 text-sm text-muted">Changes apply to your next call.</p>
        </div>
        <SettingSelect
          label="Provider"
          value={settings.values.adapter!}
          options={settings.catalog.map((item) => ({ value: item.adapter, label: item.label }))}
          change={provider}
          disabled={status.busy}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <SettingSelect
            label="Live model"
            value={settings.values.model ?? ''}
            options={catalog.models.map((value) => ({ value }))}
            change={(model) => update({ model })}
            disabled={status.busy || !catalog.models.length}
          />
          <SettingSelect
            label="Voice"
            value={settings.values.voice ?? ''}
            options={catalog.voices.map((value) => ({ value }))}
            change={(voice) => update({ voice })}
            disabled={status.busy || !catalog.voices.length}
          />
        </div>
        <p className="text-xs text-muted">Voice previews need a live call.</p>
        <Advanced state={state} />
      </div>
      <SettingsFooter
        status={status}
        reset={reset}
        disabled={!Object.keys(settings.overrides).length}
      />
    </section>
  );
}
