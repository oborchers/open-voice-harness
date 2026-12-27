import {
  parseArtifactAction,
  parseArtifactChange,
  parseArtifactCreate,
  parseArtifactOpen,
  type Store,
} from '@ovh/core';
import { InputError, parseId } from '@ovh/core/contracts';
import type { Artifact, ArtifactAction } from '@ovh/core/contracts';
import { revoked, ServiceUnavailable } from './api-errors';
import { artifactMissing, type ArtifactSender, type ClientArtifacts } from './artifact-client';
import { principal, senderName, type RequestIdentity } from './credentials';
import { withKey } from './message-api';
import { readJson } from './request-json';

const refused = {
  stale_revision: 'The text has changed',
  nothing_to_undo: 'There is no change to take back',
} as const;

const unknown = () => Response.json({ error: artifactMissing }, { status: 404 });
const current = (artifact: Artifact) =>
  Response.json(artifact, { headers: { 'Cache-Control': 'no-store' } });

function apply(store: Store, found: Artifact, input: ArtifactAction): Response | Artifact {
  const { action, revision, step } = input;
  if (action === 'open') {
    // The user's own tap moves the step and asks no screen to jump.
    return store.artifacts.open(found, step === undefined ? undefined : { step }, 'user');
  }
  if (action === 'close') return store.artifacts.close(found);
  if (action === 'seen') {
    if (revision === undefined) throw new InputError('Seen needs the revision that was in sight');
    return store.artifacts.seen(found, revision);
  }
  if (revision === undefined) throw new InputError('Undo needs the revision it takes back');
  const { artifact, problem } = store.artifacts.undo(found, revision, { kind: 'user' });
  if (!problem) return artifact;
  const reason = refused[problem.code as keyof typeof refused];
  return Response.json({ error: reason }, { status: 409 });
}

function remove(clients: ClientArtifacts, id: string, identity: RequestIdentity): Response {
  const by = identity.kind === 'operator' ? 'user' : 'client';
  return clients.remove(id, by) ? Response.json({ deletedId: id }) : unknown();
}

interface Write {
  clients: ClientArtifacts;
  sender: ArtifactSender;
  body: unknown;
}

function add({ clients, sender, body }: Write): Response {
  const { id } = clients.create(sender, parseArtifactCreate(body));
  return current(clients.read(id)!);
}

function change({ clients, sender, body }: Write, id: string): Response {
  const result = clients.change(sender, id, parseArtifactChange(body));
  if (!result) return unknown();
  if ('refusal' in result) return Response.json(result.refusal, { status: 409 });
  return current(result.artifact);
}

/** The user reads an artifact, opens it from its card, closes it or takes a change back. */
function ownArtifact(store: Store, folder: string, id: string, input?: ArtifactAction): Response {
  const record = store.record(parseId('art', id));
  if (!record || store.session(record.sessionId).folder !== folder) return unknown();
  const artifact = input ? apply(store, record as Artifact, input) : (record as Artifact);
  return artifact instanceof Response ? artifact : current(artifact);
}

function methods(id: string | undefined, opening: boolean): string[] {
  if (!id || opening) return ['POST'];
  return ['GET', 'POST', 'PATCH', 'DELETE'];
}

function route(request: Request) {
  const match = /^\/v1\/artifacts(?:\/([^/]+)(\/open)?)?$/.exec(new URL(request.url).pathname);
  if (!match) return;
  const [, id, opening] = match;
  return methods(id, !!opening).includes(request.method) ? { id, opening: !!opening } : undefined;
}

function show(clients: ClientArtifacts, id: string, body: unknown): Response {
  const opened = clients.open(id, parseArtifactOpen(body));
  return opened ? Response.json(opened) : unknown();
}

/**
 * The user's routes on one artifact, and the two by which another sender creates and changes
 * one with its own credential.
 */
export function artifactApi(store: Store, folder: string, clients?: ClientArtifacts) {
  return async (request: Request, identity: RequestIdentity, valid: () => boolean) => {
    const found = route(request);
    if (!found) return;
    const { id, opening } = found;
    const body = ['GET', 'DELETE'].includes(request.method) ? undefined : await readJson(request);
    if (!valid()) return revoked();
    if (id && !opening && ['GET', 'POST'].includes(request.method))
      return ownArtifact(store, folder, id, body ? parseArtifactAction(body) : undefined);
    if (!clients) throw new ServiceUnavailable('Artifacts unavailable');
    if (id && opening) return show(clients, id, body);
    if (id && request.method === 'DELETE') return remove(clients, id, identity);
    const write = {
      clients,
      sender: { principal: principal(identity), name: senderName(identity) },
      body: withKey(body, request.headers.get('idempotency-key') ?? ''),
    };
    return id ? change(write, id) : add(write);
  };
}
