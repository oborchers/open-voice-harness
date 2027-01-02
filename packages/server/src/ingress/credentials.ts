import { jobPrincipal, type Tokens } from '@ovh/core';
import type { OAuthClientAccess } from '@ovh/core/contracts';
import { remoteOperation, type ListenerAccess, type Operation } from './access';
import type { JobAccess } from './mcp-jobs';

export interface CredentialLifetime {
  valid: () => boolean;
  watch: (expired: () => void) => () => void;
}

interface LocalCredential extends Omit<JobAccess, 'valid' | 'watch'>, CredentialLifetime {
  kind: 'local-token';
  sender: string;
  ownsSender(): boolean;
}

interface OAuthCredential extends Omit<JobAccess, 'valid' | 'watch'>, CredentialLifetime {
  kind: 'oauth-client';
  sender: string;
  displayName?: string;
  remote: true;
}

export type ApiCredential = LocalCredential | OAuthCredential;
export type RequestIdentity =
  | ApiCredential
  | ({ kind: 'operator'; sender: string } & CredentialLifetime)
  | { kind: 'local'; sender: 'local' };

export interface RemoteOAuth {
  route(request: Request): Promise<Response>;
  credential(token: string): OAuthCredential | undefined;
  challenge(invalid: boolean): string;
  clients(): OAuthClientAccess[];
}

export function credential(
  request: Request,
  operation: Operation,
  options: {
    tokens: Tokens;
    remoteOAuth?: RemoteOAuth | undefined;
    access?: ListenerAccess | undefined;
    watchToken?: (valid: () => boolean, expired: () => void) => () => void;
  },
): ApiCredential | undefined {
  const token = /^Bearer ([^\s,]+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!token) return;
  if (options.access === 'browser')
    return remoteOperation(operation) ? options.remoteOAuth?.credential(token) : undefined;
  const local = options.tokens.credential(token);
  if (!local) return;
  const valid = () => {
    const current = options.tokens.credential(token);
    return current?.owner === local.owner && current.submit === local.submit;
  };
  return {
    ...local,
    kind: 'local-token',
    valid,
    ownsSender: () => options.tokens.ownsSender(local.owner, local.sender),
    watch: (expired) => options.watchToken?.(valid, expired) ?? (() => {}),
  };
}

export function jobCredential(identity: RequestIdentity): ApiCredential | undefined {
  return identity.kind === 'oauth-client' || identity.kind === 'local-token' ? identity : undefined;
}

export function principal(identity: RequestIdentity): string {
  if (identity.kind === 'local') return identity.sender;
  return identity.kind === 'local-token'
    ? jobPrincipal(identity.owner)
    : identity.kind === 'operator'
      ? `operator:${identity.sender}`
      : identity.owner;
}

/** The name a sender's content carries: the client's own name, never an OAuth client ID if known. */
export function senderName(identity: RequestIdentity): string {
  return identity.kind === 'oauth-client'
    ? (identity.displayName ?? identity.sender)
    : identity.sender;
}

/** Who sends content: the owner of its retries, its name and the agent it is. */
export function clientSender(identity: RequestIdentity) {
  return {
    principal: principal(identity),
    name: senderName(identity),
    backend: backendSender(identity),
  };
}

export function validIdentity(identity: RequestIdentity): boolean {
  return identity.kind === 'local' || identity.valid();
}

export function backendSender(identity: RequestIdentity): string | undefined {
  if (identity.kind === 'local') return identity.sender;
  return identity.kind === 'local-token' && identity.ownsSender() ? identity.sender : undefined;
}
