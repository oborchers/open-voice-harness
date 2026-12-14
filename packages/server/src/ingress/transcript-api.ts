import { ConversationMissing, type Store } from '@ovh/core';
import {
  InputError,
  parseId,
  transcriptVerificationLimit,
  type SessionId,
  type TranscriptCallVerification,
} from '@ovh/core/contracts';
import type { RequestIdentity } from './credentials';
import { directLoopbackPeer } from './security';

export function transcriptApi(
  request: Request,
  { store, sessionId }: { store: Store; sessionId: SessionId },
  identity: RequestIdentity | Response,
  peer: string | undefined,
) {
  if (!request.headers.has('authorization'))
    return Response.json({ error: 'Bearer token required' }, { status: 401 });
  if (identity instanceof Response) return identity;
  if (identity.kind !== 'local-token' || !identity.transcriptVerify)
    return Response.json({ error: 'transcript:verify permission required' }, { status: 403 });
  if (!directLoopbackPeer(request, peer))
    return Response.json({ error: 'Direct loopback request required' }, { status: 403 });

  const url = new URL(request.url);
  const requestedSession = parseId('ses', url.pathname.split('/')[3] ?? '');
  const ids = url.searchParams.getAll('ids');
  const callIds = url.searchParams.getAll('callId');
  if (ids.length + callIds.length !== 1) throw new InputError('Supply either ids or callId');
  const folder = store.session(sessionId).folder;
  const result =
    ids[0] === undefined
      ? callProof(store, folder, requestedSession, callIds[0]!)
      : store.conversations.verifyTranscript(folder, requestedSession, transcriptSequences(ids[0]));
  return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
}

function transcriptSequences(ids: string): number[] {
  const requested = ids.split(',', transcriptVerificationLimit + 1);
  if (requested.length > transcriptVerificationLimit)
    throw new InputError(`Request at most ${transcriptVerificationLimit} transcript IDs`);
  return requested.map((id) => {
    const sequence = Number(id);
    if (!Number.isSafeInteger(sequence) || sequence < 1 || String(sequence) !== id)
      throw new InputError('Invalid transcript ID');
    return sequence;
  });
}

function callProof(
  store: Store,
  folder: string,
  sessionId: SessionId,
  id: string,
): TranscriptCallVerification {
  const callId = parseId('call', id);
  const proof = store.remoteMcp.read(sessionId, callId)?.data.userTranscript;
  if (!proof) throw new ConversationMissing('Transcript proof not found');
  const { entries, references = [], overflow = false, ...window } = proof;
  const verified = store.conversations.verifyTranscript(
    folder,
    sessionId,
    entries.map(({ sequence }) => sequence),
  );
  const roles = new Map(verified.entries.map(({ sequence, role }) => [sequence, role]));
  return {
    proof: {
      ...window,
      overflow,
      references,
      entries: entries.map((entry) => {
        const role = roles.get(entry.sequence);
        if (role !== 'user' && role !== 'typed')
          throw new ConversationMissing('Transcript proof entry not found');
        return { ...entry, role };
      }),
    },
  };
}
