import { parseArtifactAction, type Store } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { Artifact } from '@ovh/core/contracts';
import { revoked } from './api-errors';
import { readJson } from './request-json';

/** The user reads an artifact, opens it from its card or closes it. */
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
    const artifact = input ? store.artifacts[input.action](found) : found;
    return Response.json(artifact, { headers: { 'Cache-Control': 'no-store' } });
  };
}
