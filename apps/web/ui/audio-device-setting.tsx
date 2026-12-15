import { useCallback, useEffect, useState } from 'react';
import type { BrowserEnv } from '../platform/browser';
import { SettingSelect } from './setting-select';

export function useDeviceList(
  list: () => Promise<MediaDeviceInfo[]>,
  watch: BrowserEnv['microphones']['watch'],
) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>();
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((previous) => previous + 1), []);
  useEffect(() => watch(refresh), [watch, refresh]);
  useEffect(() => {
    let current = true;
    void list().then(
      (next) => {
        if (current) setDevices(next);
      },
      () => {
        if (current) setDevices(undefined);
      },
    );
    return () => {
      current = false;
    };
  }, [list, version]);
  return { devices, refresh };
}

export function AudioDeviceSetting({
  label,
  deviceName,
  devices,
  selected,
  choose,
}: {
  label: string;
  deviceName: string;
  devices: MediaDeviceInfo[] | undefined;
  selected: string;
  choose: (id: string) => void;
}) {
  const value = selected ? `device:${selected}` : 'default';
  const options = [
    { value: 'default', label: 'System default' },
    ...(devices ?? []).map(({ deviceId, label }, index) => ({
      value: `device:${deviceId}`,
      label: label || `${deviceName} ${index + 1}`,
    })),
  ];
  const missing = selected && !options.some((option) => option.value === value);
  if (missing) options.push({ value, label: `Saved ${deviceName.toLowerCase()} unavailable` });
  return (
    <div className="space-y-2">
      <SettingSelect
        label={label}
        value={value}
        options={options}
        change={(next) => choose(next === 'default' ? '' : next.slice('device:'.length))}
      />
      <p className="text-sm text-muted" role="status">
        {missing
          ? `The browser does not list the saved ${deviceName.toLowerCase()}. If it cannot be opened, the system default is used.`
          : selected
            ? 'The next call uses this device.'
            : 'The next call follows the system default.'}
      </p>
    </div>
  );
}
