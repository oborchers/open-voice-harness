import { useEffect, useState } from 'react';
import type { BrowserEnv } from '../platform/browser';
import { microphoneKey } from '../platform/microphones';
import { AudioDeviceSetting, useDeviceList } from './audio-device-setting';
import { Button } from './button';
import { InputLevel, useMicrophoneTest } from './microphone-test';

export function MicrophoneSetting({
  env,
  calling,
  accessChanged,
}: {
  env: BrowserEnv;
  calling: boolean;
  accessChanged: () => void;
}) {
  const [selected, setSelected] = useState(() => env.stored(microphoneKey) ?? '');
  const { devices, refresh } = useDeviceList(env.microphones.list, env.microphones.watch);
  const [allowing, setAllowing] = useState(false);
  const [accessError, setAccessError] = useState('');
  const { status, error, level, usingDefault, test, stop } = useMicrophoneTest(env);
  useEffect(() => {
    if (calling) stop();
    else if (status === 'testing') {
      refresh();
      accessChanged();
    }
  }, [calling, status, stop, refresh, accessChanged]);
  const allow = async () => {
    setAllowing(true);
    setAccessError('');
    try {
      await env.microphones.allow();
      refresh();
      accessChanged();
    } catch {
      setAccessError(
        'Microphone access is unavailable. Check your browser permissions and try again.',
      );
    } finally {
      setAllowing(false);
    }
  };
  return (
    <section className="space-y-3">
      <AudioDeviceSetting
        label="Microphone"
        deviceName="Microphone"
        devices={devices}
        selected={selected}
        choose={(id) => {
          stop();
          env.store(microphoneKey, id);
          setSelected(id);
        }}
      />
      <InputLevel level={level} status={status} />
      {usingDefault && (
        <p role="status" className="text-sm text-muted">
          The saved microphone could not be opened. Testing the system default.
        </p>
      )}
      {calling && <p className="text-sm text-muted">End the call before testing the microphone.</p>}
      <div className="flex flex-wrap gap-2">
        {status === 'idle' ? (
          <Button onClick={() => void test()} disabled={calling || allowing}>
            {error ? 'Try microphone again' : 'Test microphone'}
          </Button>
        ) : (
          <Button onClick={stop}>Stop microphone test</Button>
        )}
        {(!devices?.some(({ label }) => label) || accessError) && (
          <Button onClick={() => void allow()} disabled={calling || allowing || status !== 'idle'}>
            {allowing ? 'Waiting for access…' : 'Allow microphone access'}
          </Button>
        )}
      </div>
      {(error || accessError) && (
        <p role="alert" className="text-sm text-bad">
          {error || accessError}
        </p>
      )}
    </section>
  );
}
