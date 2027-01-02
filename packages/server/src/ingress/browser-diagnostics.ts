import {
  parseBrowserDiagnosticBatch,
  conversationId,
  BrowserDiagnosticRateLimit,
  type Store,
} from '@ovh/core';
import { InvalidInput } from '@ovh/core/contracts';
import { validIdentity, principal, type RequestIdentity } from './credentials';

/** Also accepts late hangup and offline reports for the original conversation. */
export async function browserDiagnostics(
  request: Request,
  store: Store,
  folder: string,
  identity: RequestIdentity,
): Promise<Response> {
  const text = await request.text();
  if (text.length > 24_000) return new Response('Diagnostic batch too large', { status: 413 });
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new InvalidInput('Invalid JSON body');
  }
  const batch = parseBrowserDiagnosticBatch(value);
  if (!validIdentity(identity)) return new Response('Credential revoked', { status: 401 });
  store.conversations.get(folder, conversationId(batch.sessionId));
  try {
    const receipt = store.mutate(
      `${principal(identity)}:browser-diagnostics:${batch.sessionId}`,
      batch.id,
      JSON.stringify(batch),
      () => ({ accepted: store.browserDiagnostics(batch) }),
    );
    return Response.json(receipt);
  } catch (error) {
    if (!(error instanceof BrowserDiagnosticRateLimit)) throw error;
    return Response.json(
      { accepted: 0 },
      { status: 429, headers: { 'Retry-After': String(error.retryAfterSeconds) } },
    );
  }
}
