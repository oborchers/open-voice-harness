import type { CallEnd, EffectiveConfig } from '@ovh/core/contracts';
import type { ListenerAccess } from './access';
import { CallOwnerMismatch } from './call-guard';
import { validIdentity, type RequestIdentity } from './credentials';
import { directLoopbackOrigin } from './security';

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
