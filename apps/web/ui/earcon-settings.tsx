import { useId, useState } from 'react';
import { Switch } from 'radix-ui';
import { Play, Square } from 'lucide-react';
import type { EarconChoice, EarconSettings, EarconSettingsInput } from '@ovh/core/contracts';
import type { Api } from '../platform/api';
import type { BrowserEnv } from '../platform/browser';
import { Button } from './button';
import { cn } from './cn';
import { SettingSelect } from './setting-select';
import { SettingsFooter, useSaveStatus } from './settings-status';
import { useSoundPreview } from './sound-preview';

const labels: Record<string, string> = {
  ready: 'Call started',
  ended: 'Call ended',
  lost: 'Connection lost',
  restored: 'Connection restored',
  standby: 'Standby',
  wake: 'Wake',
};
function Tone({
  name,
  choice,
  preview,
  profile,
  disabled,
  player,
  change,
}: {
  name: string;
  choice: EarconChoice;
  preview: string;
  profile: boolean;
  disabled: boolean;
  player: ReturnType<typeof useSoundPreview>;
  change: (choice: EarconChoice) => void;
}) {
  const label = labels[name] ?? name;
  const playing = player.current === name;
  const options = [
    { value: 'stock', label: 'Standard' },
    ...(profile ? [{ value: 'profile', label: 'Profile' }] : []),
    { value: 'off', label: 'Off' },
  ];
  return (
    <div className="grid min-h-14 grid-cols-[minmax(0,1fr)_2.25rem] items-center gap-x-3 gap-y-1 border-b border-line py-1 last:border-0 sm:grid-cols-[minmax(0,1fr)_10rem_2.25rem]">
      <span className="col-span-2 text-sm sm:col-span-1">{label}</span>
      <SettingSelect
        label={label}
        hideLabel
        value={choice}
        options={options}
        disabled={disabled}
        change={(next) => change(next as EarconChoice)}
      />
      <Button
        variant="ghost"
        size="icon"
        className="size-9 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset"
        disabled={disabled || !preview}
        aria-label={
          playing ? `Stop preview of ${label.toLowerCase()}` : `Preview ${label.toLowerCase()}`
        }
        aria-pressed={playing}
        onClick={() => void player.toggle(name, preview)}
      >
        {playing ? <Square className="size-4" /> : <Play className="size-4" />}
      </Button>
      {player.failed === name && (
        <p role="alert" className="col-span-full text-xs text-bad">
          Preview could not be played. Try again.
        </p>
      )}
    </div>
  );
}
function soundChanges(
  value: EarconSettingsInput,
  defaults: EarconSettingsInput,
): EarconSettingsInput {
  const assets = Object.fromEntries(
    Object.entries(value.assets ?? {}).filter(
      ([name, choice]) => choice !== 'profile' && choice !== defaults.assets?.[name],
    ),
  );
  return {
    ...(value.enabled !== undefined && value.enabled !== defaults.enabled
      ? { enabled: value.enabled }
      : {}),
    ...(Object.keys(assets).length ? { assets } : {}),
  };
}
function SoundRows({
  settings,
  busy,
  player,
  change,
}: {
  settings: EarconSettings;
  busy: boolean;
  player: ReturnType<typeof useSoundPreview>;
  change: (patch: EarconSettingsInput) => void;
}) {
  const enabled = settings.values.enabled ?? true;
  return (
    <div className={cn(!enabled && 'opacity-50')}>
      {Object.entries(settings.stockPreviews).map(([name, stock]) => {
        const choice = settings.values.assets?.[name] ?? 'profile';
        const preview =
          choice === 'off'
            ? ''
            : choice === 'stock'
              ? stock
              : (settings.profilePreviews[name] ?? '');
        return (
          <Tone
            key={name}
            name={name}
            choice={choice}
            preview={preview}
            profile={settings.defaults.assets?.[name] === 'profile'}
            disabled={busy || !enabled}
            player={player}
            change={(next) => change({ assets: { ...settings.values.assets, [name]: next } })}
          />
        );
      })}
    </div>
  );
}
export function EarconOptions({
  initial,
  api,
  env,
  active,
}: {
  initial: EarconSettings;
  api: Api;
  env: BrowserEnv;
  active: boolean;
}) {
  const id = useId();
  const [settings, setSettings] = useState(initial);
  const status = useSaveStatus(env, 'Sounds could not be saved. Try again.');
  const player = useSoundPreview(
    env,
    active && !status.busy && (settings.values.enabled ?? true),
    settings.values,
  );
  const save = (value: EarconSettingsInput) =>
    status.run(async () => {
      setSettings(await api.saveEarconSettings(soundChanges(value, settings.defaults)));
    });
  const change = (patch: EarconSettingsInput) => void save({ ...settings.values, ...patch });
  return (
    <section aria-labelledby="sound-settings-heading" className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
        <div>
          <h3 id="sound-settings-heading" className="font-medium">
            Call and connection sounds
          </h3>
          <p className="mt-1 text-sm text-muted">Changes apply to your next call.</p>
        </div>
        <div className="flex min-h-11 items-center justify-between gap-4">
          <label htmlFor={id} className="text-sm font-medium">
            Play sounds during calls
          </label>
          <Switch.Root
            id={id}
            aria-label="Play sounds during calls"
            checked={settings.values.enabled ?? true}
            disabled={status.busy}
            onCheckedChange={(enabled) => change({ enabled })}
            className="inline-flex h-6 w-10 shrink-0 cursor-pointer items-center rounded-full border border-muted bg-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset data-[state=checked]:border-action data-[state=checked]:bg-action disabled:opacity-50"
          >
            <Switch.Thumb className="block size-4 translate-x-1 rounded-full bg-muted transition-transform data-[state=checked]:translate-x-5 data-[state=checked]:bg-on-action motion-reduce:transition-none" />
          </Switch.Root>
        </div>
        <SoundRows settings={settings} busy={status.busy} player={player} change={change} />
        <p className="text-xs text-muted">Custom sounds come from your profile.</p>
      </div>
      <SettingsFooter
        status={status}
        reset={() => void save({})}
        disabled={!Object.keys(settings.overrides).length}
      />
    </section>
  );
}
