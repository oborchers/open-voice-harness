import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import type { LookupFunction } from 'node:net';
import { publicAddress } from './tool-web';

export interface HttpNetworkRequest {
  url: URL;
  method: string;
  headers: { [key: string]: string };
  body?: string;
  privateNetwork: boolean;
  maxBytes: number;
  signal: AbortSignal;
}
export interface HttpResponse {
  status: number;
  location?: string;
  contentType: string;
  text: string;
}
export async function requestHttp(input: HttpNetworkRequest): Promise<HttpResponse> {
  const host = input.url.hostname.replace(/^\[|\]$/g, '');
  if (!['http:', 'https:'].includes(input.url.protocol) || input.url.username || input.url.password)
    throw new Error('HTTP target is not allowed');
  const addresses = isIP(host)
    ? [{ address: host, family: isIP(host) }]
    : await lookup(host, { all: true });
  input.signal.throwIfAborted();
  if (
    !addresses.length ||
    (!input.privateNetwork && !addresses.every(({ address }) => publicAddress(address)))
  )
    throw new Error('Private HTTP target is blocked');
  const address = addresses.find((value) => value.family === 4) ?? addresses[0]!;
  return new Promise((resolve, reject) => {
    const request = (input.url.protocol === 'https:' ? httpsRequest : httpRequest)(
      input.url,
      {
        method: input.method,
        headers: input.headers,
        signal: input.signal,
        agent: false,
        family: address.family,
        // Pin the checked address, preserving the original Host and TLS server name.
        lookup: pinnedLookup(address),
      },
      (response) => {
        const parts: Buffer[] = [];
        let bytes = 0;
        response.on('data', (part: Buffer) => {
          bytes += part.byteLength;
          if (bytes > input.maxBytes) {
            response.destroy(new Error('HTTP response byte limit exceeded'));
            return;
          }
          parts.push(part);
        });
        response.on('error', reject);
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            ...(response.headers.location ? { location: response.headers.location } : {}),
            contentType: response.headers['content-type'] ?? '',
            text: Buffer.concat(parts).toString('utf8'),
          }),
        );
      },
    );
    request.on('error', reject);
    request.end(input.body);
  });
}

/** Node may ask for one address or an array, even when family was specified. */
export function pinnedLookup(address: { address: string; family: number }): LookupFunction {
  return (_host, options, callback) => {
    if (options.all) callback(null, [address]);
    else callback(null, address.address, address.family);
  };
}
