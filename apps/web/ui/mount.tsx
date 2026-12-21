import { QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { httpApi } from '../platform/api';
import { browserEnv } from '../platform/browser';
import { MobileCall } from '../platform/mobile-call';
import { CallDiagnostics } from '../platform/call-diagnostics';
import { keepAwakeKey } from '../platform/mobile-call';
import { createCall } from '../platform/call';
import { microphoneKey } from '../platform/microphones';
import { audioOutputKey } from '../platform/audio-output';
import { connectEvents } from '../platform/events';
import { serverState } from '../platform/server-state';
import { deferVoiceWarmup } from '../platform/voice-warmup';
import { warmSilero } from '../platform/model';
import { App } from './app';
import { watchInput } from './input-modality';
import type { Ports } from './hooks';

export function browserPorts(): Ports {
  const env = browserEnv();
  const preference = env.stored(keepAwakeKey);
  const diagnostics = new CallDiagnostics(() => {
    const mode =
      env.matches('(display-mode: standalone)') ||
      (navigator as Navigator & { standalone?: boolean }).standalone;
    return `${mode ? 'Home Screen app' : 'browser tab'} / ${navigator.userAgent}`;
  });
  const mobile = new MobileCall(
    window,
    diagnostics.record,
    preference === undefined ? undefined : preference === 'true',
  );
  const showDevice =
    mobile.tapForCapture || new URL(window.location.href).searchParams.has('calltest');
  return {
    api: httpApi(),
    env,
    createCall: (changed) =>
      createCall(changed, undefined, {
        mobile,
        record: diagnostics.record,
        microphone: () => env.stored(microphoneKey),
        audioOutput: () => (env.outputs.supported() ? env.stored(audioOutputKey) : undefined),
      }),
    warmVoiceDetector: () => deferVoiceWarmup(warmSilero),
    ...(showDevice ? { device: { mobile, diagnostics } } : {}),
    subscribe: connectEvents,
  };
}
/** One cache of server state for the views inside it. */
export function ServerState({ children }: { children: ReactNode }) {
  const [client] = useState(serverState);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

export function mountApp(page: Document, ports: Ports = browserPorts()): Root {
  watchInput(page);
  const root = createRoot(page.querySelector('#root')!);
  root.render(
    <ServerState>
      <App ports={ports} />
    </ServerState>,
  );
  return root;
}
