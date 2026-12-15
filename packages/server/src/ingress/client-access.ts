import type { Tokens } from '@ovh/core';
import type { ClientAccessSettings, RuntimeConfig } from '@ovh/core/contracts';
import type { RemoteOAuth, RequestIdentity } from './credentials';
import { localOperatorRequest } from './security';

export function clientAccess(
  request: Request,
  options: {
    config: { values: RuntimeConfig };
    tokens: Tokens;
    remoteOAuth?: RemoteOAuth;
  },
  identity: RequestIdentity,
  peer: string | undefined,
): Response {
  const { auth, server } = options.config.values;
  const configuredId = options.tokens.configuredOwner();
  const data: ClientAccessSettings = {
    authMode: auth.mode,
    editable: localOperatorRequest(request, server, peer, identity.kind),
    issued: options.tokens.issued(),
    ...(configuredId ? { configuredId } : {}),
    ...(options.remoteOAuth ? { oauth: options.remoteOAuth.clients() } : {}),
  };
  return Response.json(data, { headers: { 'Cache-Control': 'no-store' } });
}
