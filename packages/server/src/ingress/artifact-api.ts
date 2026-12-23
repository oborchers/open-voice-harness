import { parseArtifactAction, type Store } from '@ovh/core';
import { InputError, parseId } from '@ovh/core/contracts';
import type { Artifact, ArtifactAction } from '@ovh/core/contracts';
import { revoked } from './api-errors';
import { readJson } from './request-json';

const refused = {
  stale_revision: 'The text has changed',
  nothing_to_undo: 'There is no change to take back',
} as const;

function apply(store: Store, found: Artifact, input: ArtifactAction): Response | Artifact {
  const { action, revision } = input;
  if (action !== 'undo') return store.artifacts[action](found);
  if (revision === undefined) throw new InputError('Undo needs the revision it takes back');
  const { artifact, problem } = store.artifacts.undo(found, revision, { kind: 'user' });
  if (!problem) return artifact;
  const reason = refused[problem.code as keyof typeof refused];
  return Response.json({ error: reason }, { status: 409 });
}

/** The user reads an artifact, opens it from its card, closes it or takes a change back. */
export function artifactApi(store: Store, folder: string) {
  const owned = (id: string): Artifact | undefined => {
    const record = store.record(parseId('art', id));
    if (!record || store.session(record.sessionId).folder !== folder) return;
    return record as Artifact;
  };
  return async (request: Request, valid: () => boolean): Promise<Response | undefined> => {
    const match = /^\/v1\/artifacts\/([^/]+)$/.exec(new URL(request.url).pathname);
    if (!match || (request.method !== 'GET' && request.method !== 'POST')) return;
    const input =
      request.method === 'POST' ? parseArtifactAction(await readJson(request)) : undefined;
    if (!valid()) return revoked();
    const found = owned(match[1]!);
    if (!found) return Response.json({ error: 'Artifact not found' }, { status: 404 });
    const artifact = input ? apply(store, found, input) : found;
    if (artifact instanceof Response) return artifact;
    return Response.json(artifact, { headers: { 'Cache-Control': 'no-store' } });
  };
}
