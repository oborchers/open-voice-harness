import { useCallback, useEffect, useRef, useState } from 'react';
import type { BrowserEnv } from '../platform/browser';
import { SettingSelect } from './setting-select';

export function useDeviceList(
  list: () => Promise<MediaDeviceInfo[]>,
  watch: BrowserEnv['microphones']['watch'],
) {
  const [result, setResult] = useState<{ devices?: MediaDeviceInfo[]; failed?: boolean }>({});
  const revision = useRef(0);
  const replace = useCallback((devices: MediaDeviceInfo[]) => {
    revision.current++;
    setResult({ devices });
  }, []);
  const [version, setVersion] = useState(0);
  const refresh = useCallback(() => setVersion((previous) => previous + 1), []);
  useEffect(() => watch(refresh), [watch, refresh]);
  useEffect(() => {
    const request = ++revision.current;
    void list().then(
      (next) => {
        if (request === revision.current) replace(next);
      },
      () => {
        if (request === revision.current) setResult({ failed: true });
      },
    );
    return () => {
      revision.current++;
    };
  }, [list, replace, version]);
  return { ...result, refresh, replace };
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
  if (missing)
    options.push({
      value,
      label: `Saved ${deviceName.toLowerCase()}${devices ? ' unavailable' : ''}`,
    });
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
          ? `The next call uses the system default if the saved ${deviceName.toLowerCase()} cannot be opened.`
          : selected
            ? 'The next call uses this device.'
            : 'The next call follows the system default.'}
      </p>
    </div>
  );
}
