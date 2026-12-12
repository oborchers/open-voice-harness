import type { LiveSocketFactory, RuntimeConfig, Scheduler } from '@ovh/core/contracts';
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
export type CredentialSource = string | (() => Promise<string>);
export function profileKeyEnvironment(profile: RuntimeConfig['profile']): string {
  return profile.api_key?.startsWith('env:')
    ? profile.api_key.slice(4)
    : profile.live.adapter === 'gemini-live'
      ? 'GEMINI_API_KEY'
      : 'OPENAI_API_KEY';
}
export async function providerKey(source: CredentialSource): Promise<string> {
  const key = typeof source === 'string' ? environment(source) : await source();
  if (!key) throw new Error('Configured API key reference is missing');
  return key;
}
export function providerSockets(
  apiKeyEnv: CredentialSource,
  url = liveSessionEndpoint,
): LiveSocketFactory {
  if (typeof apiKeyEnv !== 'string') return deferredSockets(apiKeyEnv, url);
  return socketsWithKey(() => environment(apiKeyEnv), url);
}
export function geminiSockets(
  source: CredentialSource,
  url = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent',
): LiveSocketFactory {
  return typeof source === 'string'
    ? socketsWithKey(() => environment(source), url, 'gemini')
    : deferredSockets(source, url, 'gemini');
}
function socketsWithKey(
  keyFor: () => string | undefined,
  url: string,
  provider = 'openai',
): LiveSocketFactory {
  return {
    open(events) {
      const key = keyFor();
      if (!key) throw new Error('Configured Live API key environment variable is missing');
      // lib.dom's overload hides Bun's header option. Keep that runtime bridge here.
      const Socket = WebSocket as unknown as {
        new (url: string, options: Bun.WebSocketOptions): WebSocket;
      };
      const headers =
        provider === 'gemini' ? { 'x-goog-api-key': key } : { Authorization: `Bearer ${key}` };
      const ws = new Socket(url, { headers });
      ws.binaryType = 'arraybuffer';
      let cancelClose: (() => void) | undefined;
      ws.onopen = () => events.open();
      ws.onmessage = ({ data }) =>
        events.message(data instanceof ArrayBuffer ? new TextDecoder().decode(data) : String(data));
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
          if (provider === 'gemini' || cancelClose || ws.readyState !== WebSocket.OPEN) {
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

function deferredSockets(
  key: () => Promise<string>,
  url: string,
  provider = 'openai',
): LiveSocketFactory {
  return {
    open(events) {
      let socket: import('@ovh/core/contracts').LiveSocket | undefined;
      let closed = false;
      void key()
        .then((value) => {
          if (!closed) socket = socketsWithKey(() => value, url, provider).open(events);
        })
        .catch(() => {
          if (!closed) events.error();
        });
      return {
        send: (data) => socket?.send(data) ?? false,
        close() {
          closed = true;
          socket?.close();
        },
      };
    },
  };
}
