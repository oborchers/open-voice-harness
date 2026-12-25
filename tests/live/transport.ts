import { geminiSocketUrl, gptAuthorization, gptSocketOptions, gptWebRtcProvider } from '@ovh/live';
import type { LiveSocketFactory } from '@ovh/core/contracts';
import { liveHttp, liveSockets, scheduler } from '../../packages/server/src/platform/provider';
import { environment } from '../../packages/server/src/platform/runtime';

function credential(source: string | (() => Promise<string>)) {
  return typeof source === 'string' ? () => environment(source) ?? '' : source;
}

export function gptSockets(source: string | (() => Promise<string>), url = gptSocketOptions.url) {
  return liveSockets({
    ...gptSocketOptions,
    url,
    authorization: gptAuthorization(credential(source)),
  });
}

export function geminiSockets(source: () => Promise<string>, url = geminiSocketUrl) {
  return liveSockets({ url, authorization: { header: 'x-goog-api-key', secret: source } });
}

/** `sideband` wraps the control socket of each session, for observation. */
export function gptSignaling(
  source: string | (() => Promise<string>),
  url?: string,
  sideband = (factory: LiveSocketFactory) => factory,
) {
  return gptWebRtcProvider(
    { http: liveHttp, socket: (options) => sideband(liveSockets(options)), scheduler },
    gptAuthorization(credential(source)),
    url,
  );
}
