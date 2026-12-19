import { expect, test } from 'bun:test';
import { parseId } from '@ovh/core/contracts';
import type { AudioWelcome, BrowserDiagnosticBatch } from '@ovh/core/contracts';
import type { ClientPorts, DeviceEvents } from '../../apps/web/client/ports';
import { BrowserDiagnostics } from '../../apps/web/platform/browser-diagnostics';
import { diagnosticPorts } from '../../apps/web/platform/diagnostic-ports';

test('platform diagnostics follow connection triggers and remain active through device close', async () => {
  const batches: BrowserDiagnosticBatch[] = [];
  let deviceEvents: DeviceEvents | undefined;
  let socketEvents: Parameters<ClientPorts['connect']>[0] | undefined;
  let network: ((online: boolean, stale?: boolean) => void) | undefined;
  let sequence = 0;
  const diagnostics = new BrowserDiagnostics({
    now: () => 1_800_000_000_000,
    uuid: () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, '0')}`,
    online: () => true,
    read: () => [],
    save() {},
    after: () => () => {},
    beacon() {},
    send: (batch) => {
      batches.push(structuredClone(batch));
      return Promise.resolve({ status: 200 });
    },
  });
  const events: DeviceEvents = { audio() {}, speech() {}, state() {}, error() {} };
  const ports: ClientPorts = {
    status() {},
    scheduler: { after: () => () => {} },
    connect(value) {
      socketEvents = value;
      return { send: () => true, close() {} };
    },
    networkEvents(value) {
      network = value;
      return () => {};
    },
    checkConnection: () => Promise.resolve(false),
    device(value) {
      deviceEvents = value;
      return {
        prepare: async () => {},
        configure: async () => {},
        receive() {},
        stop() {},
        play: async () => {},
        close: () => {
          value.browserDiagnostic?.({ kind: 'audio_context', audioState: 'closed' });
          return Promise.resolve();
        },
      };
    },
  };
  const wrapped = diagnosticPorts(ports, diagnostics, () => {});
  wrapped.status('starting');
  const device = wrapped.device(events);
  wrapped.networkEvents!(() => {});
  network!(false);
  network!(true, true);
  wrapped.connect({ open() {}, data() {}, closed() {} });
  socketEvents!.data(
    JSON.stringify({
      type: 'welcome',
      clientGen: 1,
      diagnosticSessionId: parseId('ses', `ses_${'1'.repeat(26)}`),
    } satisfies Partial<AudioWelcome>),
  );
  await wrapped.checkConnection!();
  ports.checkConnection = () => Promise.resolve(true);
  expect(await wrapped.checkConnection!()).toBe(true);
  wrapped.status('active');
  socketEvents!.data(JSON.stringify({ type: 'ready' }));
  socketEvents!.data(new Uint8Array());
  deviceEvents!.control!({ type: 'leaving' });
  deviceEvents!.control!({ type: 'webrtc_failed', clientGen: 1, providerGen: 1, playbackEpoch: 0 });
  socketEvents!.closed();
  deviceEvents!.browserDiagnostic!({ kind: 'earcon', name: 'ended', outcome: 'started' });
  await device.close();
  await diagnostics.flush();
  const recorded = batches.flatMap((batch) => batch.events);
  expect(
    recorded.filter((event) => event.kind === 'reconnect').map((event) => event.reason),
  ).toEqual([
    'offline',
    'online',
    'connect_attempt',
    'probe_failed',
    'webrtc_failed',
    'socket_closed',
  ]);
  expect(recorded.at(-1)).toMatchObject({ kind: 'audio_context', audioState: 'closed' });
  diagnostics.record({ kind: 'offline' });
  await diagnostics.flush();
  expect(batches.flatMap((batch) => batch.events)).toHaveLength(recorded.length);
  const minimal = { ...ports };
  delete minimal.networkEvents;
  delete minimal.checkConnection;
  const fallback = diagnosticPorts(minimal, diagnostics, () => {});
  fallback.networkEvents!(() => {})();
  expect(await fallback.checkConnection!()).toBe(false);
});
