import { useEffect, useState } from 'react';
import type { BrowserEnv } from '../platform/browser';
import { microphoneKey } from '../platform/microphones';
import { Button } from './button';
import { SettingSelect } from './setting-select';

function useMicrophones(microphones: BrowserEnv['microphones']) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    const refresh = () =>
      void microphones.list().then(
        (next) => {
          if (active) setDevices(next);
        },
        () => {
          if (active) setError('Microphones could not be listed.');
        },
      );
    refresh();
    const unwatch = microphones.watch(refresh);
    return () => {
      active = false;
      unwatch();
    };
  }, [microphones]);
  const allow = async () => {
    setBusy(true);
    setError('');
    try {
      setDevices(await microphones.allow());
    } catch {
      setError('Microphone access is unavailable. Check your browser permissions and try again.');
    } finally {
      setBusy(false);
    }
  };
  return { devices, error, busy, allow };
}

export function MicrophoneSetting({ env }: { env: BrowserEnv }) {
  const [selected, setSelected] = useState(() => env.stored(microphoneKey) ?? '');
  const { devices, error, busy, allow } = useMicrophones(env.microphones);
  const { value, options, unavailable } = microphoneOptions(selected, devices);
  return (
    <div className="space-y-2">
      <SettingSelect
        label="Microphone"
        value={value}
        options={options}
        change={(next) => {
          const id = next === 'default' ? '' : next.slice('device:'.length);
          env.store(microphoneKey, id);
          setSelected(id);
        }}
      />
      <p className="text-sm text-muted" role="status">
        {unavailable
          ? 'The next call uses the system default if the saved microphone cannot be found.'
          : selected
            ? 'The next call uses the microphone saved in this browser.'
            : 'The next call uses the system default for this browser.'}
      </p>
      {(!devices?.some(({ label }) => label) || error) && (
        <Button onClick={() => void allow()} disabled={busy}>
          {busy ? 'Waiting for access…' : 'Allow microphone access'}
        </Button>
      )}
      {error && (
        <p role="alert" className="text-sm text-bad">
          {error}
        </p>
      )}
    </div>
  );
}

function microphoneOptions(selected: string, devices: MediaDeviceInfo[] | undefined) {
  const listed = (devices ?? []).map(({ deviceId, label }, index) => ({
    value: `device:${deviceId}`,
    label: label || `Microphone ${index + 1}`,
  }));
  const value = selected ? `device:${selected}` : 'default';
  const options = [{ value: 'default', label: 'System default' }, ...listed];
  if (!selected || listed.some((option) => option.value === value))
    return { value, options, unavailable: false };
  const unavailable = devices !== undefined;
  options.push({ value, label: unavailable ? 'Saved microphone unavailable' : 'Saved microphone' });
  return { value, options, unavailable };
}
