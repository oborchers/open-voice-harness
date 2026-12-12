import { requiresLocalApi } from '@ovh/core';
import type { Tokens } from '@ovh/core';
import type { RuntimeConfig } from '@ovh/core/contracts';
import { remoteOperation, type ListenerAccess } from './access';
import type { JobAccess } from './mcp-jobs';

interface LocalCredential extends JobAccess {
  kind: 'local-token';
  sender: string;
}

interface OAuthCredential extends JobAccess {
  kind: 'oauth-client';
  sender: string;
  remote: true;
}

export type ApiCredential = LocalCredential | OAuthCredential;
export type RequestIdentity =
  ApiCredential | { kind: 'operator'; sender: string } | { kind: 'local'; sender: 'local' };

export interface RemoteOAuth {
  route(request: Request): Promise<Response>;
  credential(token: string): OAuthCredential | undefined;
  challenge(invalid: boolean): string;
}

export function credential(
  request: Request,
  options: {
    tokens: Tokens;
    remoteOAuth?: RemoteOAuth | undefined;
    access?: ListenerAccess | undefined;
    config: { values: RuntimeConfig };
  },
): ApiCredential | undefined {
  const token = /^Bearer ([^\s,]+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!token) return;
  if (options.access === 'browser' && requiresLocalApi(options.config.values.server))
    return remoteOperation(request) ? options.remoteOAuth?.credential(token) : undefined;
  const local = options.tokens.credential(token);
  return local && { ...local, kind: 'local-token' };
}

export function jobCredential(identity: RequestIdentity): ApiCredential | undefined {
  return identity.kind === 'oauth-client' || identity.kind === 'local-token' ? identity : undefined;
}
