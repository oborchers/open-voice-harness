import { parseBrowserDiagnosticBatch, type Store } from '@ovh/core';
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
  const batch = parseBrowserDiagnosticBatch(JSON.parse(text));
  if (!validIdentity(identity)) return new Response('Credential revoked', { status: 401 });
  const session = store.findSession(batch.sessionId);
  if (!session || session.folder !== folder)
    return new Response('Session not found', { status: 404 });
  const receipt = store.mutate(
    `${principal(identity)}:browser-diagnostics:${batch.sessionId}`,
    batch.id,
    JSON.stringify(batch),
    () => ({ accepted: store.browserDiagnostics(batch) }),
  );
  return Response.json(receipt);
}
