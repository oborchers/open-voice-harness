import { parseCallControlInput, parseVoiceStatusInput, type Messages } from '@ovh/core';
import { revoked, ServiceUnavailable } from './api-errors';
import { readJson } from './request-json';
import { principal, backendSender } from './credentials';
import type {
  CallControlInput,
  CallControlResult,
  CallEnd,
  CallStatus,
  EffectiveConfig,
} from '@ovh/core/contracts';
import { displayedCallEnd, type ListenerAccess } from './access';
import { CallOwnerMismatch } from './call-guard';
import { validIdentity, type RequestIdentity } from './credentials';
import { directLoopbackOrigin } from './security';

export interface DisplayedCallControl {
  status(owner: string): CallStatus['call'];
  end(owner: string, id: string): boolean;
}

export function callControl(
  request: Request,
  options: { config: EffectiveConfig; displayedCall?: DisplayedCallControl },
  identity: RequestIdentity,
  peer: string | undefined,
): Response {
  if (!validIdentity(identity))
    return Response.json({ error: 'Credential expired or revoked' }, { status: 401 });
  if (
    identity.kind !== 'operator' &&
    (identity.kind !== 'local' ||
      !directLoopbackOrigin(request, options.config.values.server, peer))
  )
    return Response.json({ error: 'Browser operator required' }, { status: 403 });

  const control = options.displayedCall;
  const id = displayedCallEnd.exec(new URL(request.url).pathname)?.[1];
  const result: CallStatus | CallEnd = id
    ? { ended: control?.end(identity.sender, id) ?? false }
    : { call: control?.status(identity.sender) ?? null };
  return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
}

export function callEnd(
  request: Request,
  options: {
    config: EffectiveConfig;
    access?: ListenerAccess;
    endCall?: (owner?: string) => boolean;
  },
  identity: RequestIdentity,
  peer: string | undefined,
): Response {
  if (!validIdentity(identity))
    return Response.json({ error: 'Credential expired or revoked' }, { status: 401 });
  const server = options.config.values.server;
  const listener =
    options.access === 'api' ? { host: '127.0.0.1', port: server.api_port ?? 0 } : server;
  if (identity.kind !== 'operator' && !directLoopbackOrigin(request, listener, peer))
    return Response.json(
      { error: 'Local call control requires a direct loopback connection' },
      { status: 403 },
    );
  try {
    const result: CallEnd = {
      ended: options.endCall?.(identity.kind === 'operator' ? identity.sender : undefined) ?? false,
    };
    return Response.json(result);
  } catch (error) {
    if (error instanceof CallOwnerMismatch)
      return Response.json({ error: 'Call owner required' }, { status: 403 });
    throw error;
  }
}

export type ControlCall = (action: CallControlInput['action']) => boolean;

/** Hang-up and call keys for a sender that may send a message, without the browser checks. */
export async function callAction(
  request: Request,
  control: ControlCall | undefined,
  identity: RequestIdentity,
): Promise<Response | undefined> {
  if (request.method !== 'POST' || new URL(request.url).pathname !== '/v1/call/control') return;
  const { action } = parseCallControlInput(await readJson(request));
  if (!validIdentity(identity)) return revoked();
  const result: CallControlResult = { accepted: control?.(action) ?? false };
  return Response.json(result);
}

export function voiceStatus(
  url: URL,
  messages: Messages | undefined,
  identity: RequestIdentity,
): Response {
  if (!messages) throw new ServiceUnavailable('Back-channel unavailable');
  const input = parseVoiceStatusInput(Object.fromEntries(url.searchParams));
  return Response.json(messages.voiceStatus(input, principal(identity), backendSender(identity)), {
    headers: { 'Cache-Control': 'no-store' },
  });
}
