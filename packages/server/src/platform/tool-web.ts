import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { JsonValue, WebFetchConfig } from '@ovh/core/contracts';

export interface WebNetwork {
  addresses(host: string): Promise<string[]>;
  fetch(url: URL, signal: AbortSignal): Promise<Response>;
}
const network: WebNetwork = {
  addresses: async (host) =>
    isIP(host) ? [host] : (await lookup(host, { all: true })).map(({ address }) => address),
  fetch: (url, signal) => fetch(url, { signal, redirect: 'manual' }),
};
export function publicAddress(address: string): boolean {
  if (isIP(address) === 6)
    return (
      /^[23][0-9a-f]{3}:/i.test(address) &&
      !/^(?:2001:(?:0?db8|0{1,4}):|2001::|2002:)/i.test(address)
    );
  if (isIP(address) !== 4) return false;
  const value = address.split('.').reduce((result, part) => result * 256 + Number(part), 0);
  const blocked: [number, number][] = [
    [0x00000000, 8],
    [0x0a000000, 8],
    [0x64400000, 10],
    [0x7f000000, 8],
    [0xa9fe0000, 16],
    [0xac100000, 12],
    [0xc0000000, 24],
    [0xc0a80000, 16],
    [0xc6120000, 15],
    [0xe0000000, 4],
    [0xf0000000, 4],
  ];
  return !blocked.some(
    ([network, bits]) => Math.floor(value / 2 ** (32 - bits)) === network / 2 ** (32 - bits),
  );
}
function domainMatch(host: string, rule: string): boolean {
  rule = rule.toLowerCase();
  return rule.startsWith('*.') ? host.endsWith(rule.slice(1)) : host === rule;
}
async function allowed(url: URL, transport: WebNetwork, domains?: WebFetchConfig): Promise<void> {
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (
    domains?.blocked_domains?.some((rule) => domainMatch(host, rule)) ||
    (domains?.allowed_domains && !domains.allowed_domains.some((rule) => domainMatch(host, rule)))
  )
    throw new Error('Web domain is blocked by profile');
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error('Only public HTTP(S) URLs without credentials are supported');
  const addresses = await transport.addresses(url.hostname.replace(/^\[|\]$/g, ''));
  if (!addresses.length || !addresses.every(publicAddress))
    throw new Error('Private web target is blocked');
}
async function pageText(
  response: Response,
  bytes: number,
): Promise<{ text: string; truncated: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) return { text: '', truncated: false };
  const parts: Uint8Array[] = [];
  let length = 0;
  let truncated = false;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      const remaining = bytes - length;
      parts.push(part.value.subarray(0, remaining));
      length += part.value.length;
      if (length >= bytes) {
        truncated = true;
        break;
      }
    }
  } finally {
    await reader.cancel();
  }
  return { text: Buffer.concat(parts).toString('utf8'), truncated };
}
export async function fetchPage(
  input: {
    url: string;
    bytes: number;
    timeout: number;
    signal: AbortSignal;
    domains?: WebFetchConfig | undefined;
  },
  transport: WebNetwork = network,
): Promise<JsonValue> {
  let url = new URL(input.url);
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(input.timeout)]);
  for (let redirects = 0; redirects <= 5; redirects++) {
    await allowed(url, transport, input.domains);
    signal.throwIfAborted();
    const response = await transport.fetch(url, signal);
    const location = response.headers.get('location');
    if ([301, 302, 303, 307, 308].includes(response.status) && location) {
      await response.body?.cancel();
      url = new URL(location, url);
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Web HTTP ${response.status}`);
    }
    return {
      url: url.href,
      contentType: response.headers.get('content-type'),
      ...(await pageText(response, input.bytes)),
    };
  }
  throw new Error('Too many web redirects');
}
