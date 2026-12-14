import type { Store } from '@ovh/core';
import {
  InputError,
  parseId,
  type SessionId,
  type TranscriptVerification,
} from '@ovh/core/contracts';
import type { RequestIdentity } from './credentials';

export function transcriptApi(
  request: Request,
  { store, sessionId }: { store: Store; sessionId: SessionId },
  identity: RequestIdentity | Response,
) {
  if (!request.headers.has('authorization'))
    return Response.json({ error: 'Bearer token required' }, { status: 401 });
  if (identity instanceof Response) return identity;
  if (identity.kind !== 'local-token' || !identity.transcriptVerify)
    return Response.json({ error: 'transcript:verify permission required' }, { status: 403 });

  const url = new URL(request.url);
  const requestedSession = parseId('ses', url.pathname.split('/')[3] ?? '');
  const ids = url.searchParams.getAll('ids');
  if (ids.length !== 1) throw new InputError('Supply one comma-separated ids parameter');
  const sequences = ids[0]!.split(',').map((id) => {
    const sequence = Number(id);
    if (!Number.isSafeInteger(sequence) || sequence < 1 || String(sequence) !== id)
      throw new InputError('Invalid transcript ID');
    return sequence;
  });
  const result: TranscriptVerification = {
    entries: store.conversations.verifyTranscript(
      store.session(sessionId).folder,
      requestedSession,
      sequences,
    ),
  };
  return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
}
