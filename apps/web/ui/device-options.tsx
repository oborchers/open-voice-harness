import { useState, useSyncExternalStore } from 'react';
import { Button } from './button';
import type { BrowserEnv } from '../platform/browser';
import type { CallDiagnostics } from '../platform/call-diagnostics';
import { keepAwakeKey } from '../platform/mobile-call';
import type { MobileCall } from '../platform/mobile-call';
import type { CallState } from '../state/call';
import { useDeviceList } from './audio-device-setting';
import { OutputSetting } from './output-setting';
import { MicrophoneSetting } from './microphone-setting';

export function AudioRecovery({
  state,
  resume,
}: {
  state: CallState;
  resume?: (() => void) | undefined;
}) {
  if (!state.audioInterrupted || !resume) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-raise px-4 py-2">
      <p role="status" className="text-sm text-warn">
        {state.status === 'audio_resume_failed'
          ? 'Audio could not resume. Check microphone access and try again.'
          : 'Audio paused. Tap to resume your call.'}
      </p>
      <Button onClick={resume}>Resume audio</Button>
    </div>
  );
}

function TestLog({ diagnostics }: { diagnostics: CallDiagnostics }) {
  const log = useSyncExternalStore(diagnostics.subscribe, diagnostics.snapshot);
  const enabled = diagnostics.enabled();
  return (
    <section className="space-y-3">
      <h3 className="font-medium">Call test log</h3>
      <p className="text-sm text-muted">
        Use test phrases only. The last 500 events stay in this page until you clear the log or
        reload.
      </p>
      <div className="flex flex-wrap gap-2">
        {enabled ? (
          <>
            <Button onClick={() => diagnostics.record('test marker', 'about to lock or switch')}>
              Mark before leaving
            </Button>
            <Button onClick={() => diagnostics.stop()}>Stop recording</Button>
          </>
        ) : (
          <Button onClick={() => diagnostics.start()}>Start recording</Button>
        )}
        <Button onClick={() => diagnostics.clear()} disabled={!log}>
          Clear
        </Button>
      </div>
      {log && (
        <textarea
          aria-label="Call test events"
          readOnly
          value={log}
          className="h-52 w-full rounded-lg border border-line bg-bg p-2 font-mono text-xs text-ink"
        />
      )}
    </section>
  );
}

export function DeviceOptions({
  env,
  calling,
  mobile,
  diagnostics,
}: {
  env: BrowserEnv;
  calling: boolean;
  mobile?: MobileCall;
  diagnostics?: CallDiagnostics;
}) {
  const [wake, setWake] = useState(() => mobile?.keepAwake() ?? false);
  const { devices, refresh } = useDeviceList(env.outputs.list, env.microphones.watch);
  return (
    <div className="space-y-6">
      <p className="text-sm text-muted">
        Device choices are saved in this browser. The microphone check and test sound run here
        without starting a call.
      </p>
      <MicrophoneSetting env={env} calling={calling} accessChanged={refresh} />
      <OutputSetting env={env} devices={devices} calling={calling} />
      {mobile?.canWake && (
        <label className="flex min-h-11 items-center gap-3 text-sm text-ink">
          <input
            type="checkbox"
            checked={wake}
            onChange={(event) => {
              const enabled = event.currentTarget.checked;
              setWake(mobile.keepAwake(enabled));
              env.store(keepAwakeKey, String(enabled));
            }}
          />
          Keep screen awake during calls
        </label>
      )}
      {diagnostics && <TestLog diagnostics={diagnostics} />}
    </div>
  );
}
