import type { LiveSettings, LiveSettingsInput } from '@ovh/core/contracts';
import { SettingSelect } from './setting-select';

type DetectionKey = 'startSensitivity' | 'endSensitivity' | 'prefixPaddingMs' | 'silenceDurationMs';
const labels: Record<DetectionKey, string> = {
  startSensitivity: 'Speech start sensitivity',
  endSensitivity: 'Speech end sensitivity',
  prefixPaddingMs: 'Speech prefix',
  silenceDurationMs: 'Silence before speech ends',
};
function options(key: DetectionKey, value: string) {
  if (key === 'startSensitivity' || key === 'endSensitivity')
    return [
      {
        value: 'low',
        label:
          key === 'startSensitivity' ? 'Low (fewer noise triggers)' : 'Low (longer speech gaps)',
      },
      { value: 'high', label: 'High' },
    ];
  const durations =
    key === 'prefixPaddingMs' ? [0, 100, 200, 300, 500] : [100, 300, 500, 800, 1000];
  return [...new Set([...durations, Number(value)])]
    .sort((a, b) => a - b)
    .map((ms) => ({ value: String(ms), label: `${ms} ms` }));
}
export function LiveDetectionSettings({
  settings,
  update,
  disabled,
}: {
  settings: LiveSettings;
  update: (patch: LiveSettingsInput) => void;
  disabled: boolean;
}) {
  const catalog = settings.catalog.find((item) => item.adapter === settings.values.adapter)!;
  const supported = catalog.detectionSettings ?? [];
  const visible = supported.filter(
    (key) => key === 'startSensitivity' || settings.values.interruptionSource === 'provider',
  );
  return (
    <>
      {!!catalog.interruptionSources?.length && (
        <SettingSelect
          label="Interruption detection"
          value={settings.values.interruptionSource ?? catalog.interruptionSources[0]!}
          options={catalog.interruptionSources.map((value) => ({
            value,
            label:
              value === 'provider'
                ? 'Provider speech detection'
                : 'Local speech detection (Silero)',
          }))}
          change={(value) => update({ interruptionSource: value as 'provider' | 'local' })}
          disabled={disabled}
        />
      )}
      {visible.map((key) => {
        const value = String(
          settings.values[key] ??
            {
              startSensitivity: 'high',
              endSensitivity: 'high',
              prefixPaddingMs: 100,
              silenceDurationMs: 300,
            }[key],
        );
        return (
          <SettingSelect
            key={key}
            label={labels[key]}
            value={value}
            options={options(key, value)}
            disabled={disabled}
            change={(next) => update({ [key]: key.endsWith('Ms') ? Number(next) : next })}
          />
        );
      })}
      {!!catalog.interruptionSources?.length && (
        <p className="text-xs text-muted">
          Speech start sensitivity changes which sounds count as speech. It adds no waiting period.
          Local detection uses the microphone speech detector on this device.
        </p>
      )}
    </>
  );
}
