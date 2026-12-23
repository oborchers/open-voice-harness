import { redactDiagnostic, diagnosticPreview } from '@ovh/core/contracts';
import type { Store, Tokens } from '@ovh/core';
import type { SessionId } from '@ovh/core/contracts';
import type { RemoteOAuth } from './credentials';
import { transferPath } from './file-client';

interface AuditOptions {
  store: Store;
  tokens: Tokens;
  remoteOAuth?: RemoteOAuth;
  sessionId: SessionId;
  conversations?: { current(): SessionId };
}

export async function auditRejection(request: Request, response: Response, options: AuditOptions) {
  const path = new URL(request.url).pathname;
  if (![401, 403].includes(response.status) || (path !== '/mcp' && !path.startsWith('/v1/')))
    return;
  const token = /^Bearer\s+([^\s,]+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
  const secrets = token ? [token] : [];
  const credential = token ? auditToken(options, token) : {};
  const reason = await rejectionReason(response);
  const session = options.conversations?.current() ?? options.sessionId;
  options.store.diagnostic(
    session,
    'request.rejected',
    {
      status: response.status,
      path: diagnosticPreview(redactDiagnostic(withoutAddress(path), secrets)),
      method: request.method,
      ...credential,
    },
    'reason',
    redactDiagnostic(reason, secrets),
  );
}

/** A file address is a permission, so the record names its route alone. */
function withoutAddress(path: string): string {
  return path.startsWith(transferPath) ? `${transferPath}[redacted]` : path;
}

async function rejectionReason(response: Response): Promise<string> {
  const fallback = response.statusText || 'Request rejected';
  if (!response.headers.get('content-type')?.includes('application/json')) return fallback;
  try {
    const { error } = (await response.clone().json()) as { error?: string | { message?: string } };
    return typeof error === 'string' ? error : (error?.message ?? fallback);
  } catch {
    return fallback;
  }
}

function auditToken(options: AuditOptions, token: string) {
  const id =
    options.remoteOAuth?.credential(token)?.owner ?? options.tokens.credential(token)?.owner;
  return id ? { tokenId: id } : { tokenDigest: options.tokens.fingerprint(token) };
}
