import type { LiveSocketFactory, Scheduler } from '@ovh/core/contracts';
import { environment } from './runtime';

export const scheduler: Scheduler = {
  after(milliseconds, work) {
    const timer = setTimeout(work, milliseconds);
    timer.unref();
    return () => clearTimeout(timer);
  },
};
/** Credentials stay in the platform. Live only receives its socket port. */
export const liveSessionEndpoint = 'wss://api.openai.com/v1/live/sessions';
export function providerSockets(apiKeyEnv: string, url = liveSessionEndpoint): LiveSocketFactory {
  return {
    open(events) {
      const key = environment(apiKeyEnv);
      if (!key) throw new Error('Configured Live API key environment variable is missing');
      // lib.dom's overload hides Bun's header option. Keep that runtime bridge here.
      const Socket = WebSocket as unknown as {
        new (url: string, options: Bun.WebSocketOptions): WebSocket;
      };
      const ws = new Socket(url, { headers: { Authorization: `Bearer ${key}` } });
      let cancelClose: (() => void) | undefined;
      ws.onopen = () => events.open();
      ws.onmessage = ({ data }) => events.message(String(data));
      ws.onerror = () => events.error();
      ws.onclose = () => {
        cancelClose?.();
        events.closed();
      };
      return {
        send(data) {
          // A queued send is accepted once. Never resend it after drain.
          if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 96000) return false;
          ws.send(data);
          return true;
        },
        close() {
          if (cancelClose || ws.readyState !== WebSocket.OPEN) {
            ws.close();
            return;
          }
          // session.close was sent first. Give the API time to return usage.
          cancelClose = scheduler.after(1500, () => ws.close());
        },
      };
    },
  };
}
