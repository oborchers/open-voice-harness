import type { AudioWelcome } from '@ovh/core/contracts';
import type { ClientPorts } from '../client/ports';
import { BrowserDiagnostics, watchDiagnosticPage } from './browser-diagnostics';

/** The HTTP sink stays alive through socket loss and the final hangup tone. */
export function diagnosticPorts(ports: ClientPorts): ClientPorts {
  const diagnostics = new BrowserDiagnostics();
  watchDiagnosticPage(diagnostics);
  const record = diagnostics.record;
  return {
    ...ports,
    status(key, message) {
      if (key === 'starting') diagnostics.begin();
      ports.status(key, message);
    },
    device(events) {
      diagnostics.begin();
      const device = ports.device({ ...events, browserDiagnostic: record });
      const close = device.close.bind(device);
      device.close = async () => {
        try {
          await close();
        } finally {
          diagnostics.end();
        }
      };
      return device;
    },
    connect(events) {
      record({ kind: 'reconnect', reason: 'connect_attempt' });
      return ports.connect({
        ...events,
        data(value) {
          if (typeof value === 'string') {
            const event = JSON.parse(value) as AudioWelcome;
            if (event.type === 'welcome') diagnostics.bind(event);
          }
          events.data(value);
        },
        closed() {
          record({ kind: 'reconnect', reason: 'socket_closed' });
          events.closed();
        },
      });
    },
    checkConnection: async () => {
      const connected = (await ports.checkConnection?.()) ?? false;
      if (!connected) record({ kind: 'reconnect', reason: 'probe_failed' });
      return connected;
    },
  };
}
