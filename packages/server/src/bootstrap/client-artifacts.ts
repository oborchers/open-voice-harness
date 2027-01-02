import { findSpot } from '@ovh/core';
import { InvalidInput, parseId, textPage } from '@ovh/core/contracts';
import type {
  Artifact,
  ArtifactCreate,
  ArtifactNew,
  ArtifactOpen,
  ArtifactOpened,
  ArtifactRefusal,
} from '@ovh/core/contracts';
import { identity } from '../platform/runtime';
import { createClientArtifact, type ClientArtifactOptions } from './client-artifact-create';
import { senderConversation } from './message-routing';
import type { ArtifactSender, ClientArtifacts } from '../ingress/artifact-client';

const documentPage = 16_000;

class Refused extends Error {
  constructor(readonly problem: Omit<ArtifactRefusal, 'artifact'>) {
    super(problem.error);
  }
}

/** A sender only shows the text. It confirms nothing as seen or read. */
function show(
  store: ClientArtifactOptions['store'],
  found: Artifact | undefined,
  wanted: ArtifactOpen,
): ArtifactOpened | undefined {
  const { at, step } = wanted;
  if (at !== undefined && step !== undefined) throw new InvalidInput('Give at or step, not both');
  if (!found) return undefined;
  const jumps = at !== undefined || step !== undefined;
  const sought = jumps ? findSpot(found.data, wanted) : undefined;
  const problem = sought && 'place' in sought ? sought : undefined;
  const spot = sought && !('place' in sought) ? sought : undefined;
  const { data, id } = store.artifacts.open(found, spot);
  return {
    artifact_id: id,
    revision: data.revision,
    state: 'open',
    ...(step !== undefined && !problem && { step }),
    ...problem,
  };
}

/** A text of the user's own, in the conversation of the running call, else the selected one. */
function userText(
  options: ClientArtifactOptions,
  { title, text, topic, about }: ArtifactNew,
): Artifact {
  const { store, folder } = options;
  const session = store.workspace.callSession(folder) ?? options.current();
  return store.artifacts.create(session, {
    id: parseId('art', identity.next('art')),
    title,
    text,
    ...(topic ? { topic } : {}),
    ...(about && { about: store.workspace.subjects(folder, about) }),
    changedBy: { kind: 'user' },
  });
}

/** Texts that other senders put on screen or change. The revision rule is the model's own. */
export function clientArtifacts(options: ClientArtifactOptions): ClientArtifacts {
  const { store, folder } = options;
  const read = (id: string): Artifact | undefined => {
    const record = store.record(parseId('art', id));
    if (!record || store.session(record.sessionId).folder !== folder) return;
    return record as Artifact;
  };
  // Agents can share one credential. Each name keeps its own retries.
  const scope = (action: string, { principal, name }: ArtifactSender) =>
    `artifact-${action}:${folder}:${JSON.stringify([principal, name])}`;
  /** The reported name is shown and grants nothing. The credential decides access. */
  const reported = (sender: ArtifactSender, name?: string) => ({
    ...sender,
    name: name ?? sender.name,
  });
  const author = ({ name }: ArtifactSender) => ({ kind: 'client' as const, name });

  function create(credential: ArtifactSender, input: ArtifactCreate) {
    const sender = reported(credential, input.sender);
    const { idempotency_key: key, ...content } = input;
    const named = content.conversation_id
      ? store.conversations.get(folder, content.conversation_id).sessionId
      : undefined;
    let announce: (() => void) | undefined;
    const fallbackKey = identity.next('art');
    const request = JSON.stringify(content);
    const made = store.mutate(scope('create', sender), key ?? fallbackKey, request, () => {
      const session = named ?? senderConversation(options, sender, 'conversation_id');
      const created = createClientArtifact(options, session, content, sender);
      announce = created.announce;
      return created.artifact.id;
    });
    announce?.();
    return { id: made, revision: 1 };
  }

  function change(
    credential: ArtifactSender,
    id: string,
    input: Parameters<ClientArtifacts['change']>[2],
  ) {
    const sender = reported(credential, input.sender);
    const found = read(id);
    if (!found) return;
    const { idempotency_key: key, revision, edits, text } = input;
    if ((edits === undefined) === (text === undefined))
      throw new InvalidInput('Give exactly one of edits and text');
    const wanted = edits ? { revision, edits } : { revision, text: text! };
    const fingerprint = JSON.stringify([id, wanted]);
    try {
      // A retry is recognised here, before the revision it was written for is checked again.
      const made = store.mutate(
        scope('change', sender),
        key ?? identity.next('art'),
        fingerprint,
        () => {
          const { artifact, problem } = store.artifacts.change(found, wanted, author(sender));
          if (problem) throw new Refused(problem as Omit<ArtifactRefusal, 'artifact'>);
          return { id: artifact.id, revision: artifact.data.revision };
        },
      );
      return { artifact: read(id)!, revision: made.revision };
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      return { refusal: { ...error.problem, artifact: read(id)! } };
    }
  }

  function remove(id: string, by: 'user' | 'client' = 'client'): boolean {
    const found = read(id);
    if (found) store.deleteArtifact(found, by);
    return !!found;
  }

  /** One page of the text that was read from a file artifact. */
  function document(artifact: Artifact, offset: number) {
    const found = artifact.data.file;
    const source = found ? (options.files.text(artifact.sessionId, found.id) ?? '') : '';
    const { text: page, end } = textPage(source, offset, documentPage);
    return { text: page, nextOffset: end < source.length ? end : null };
  }

  const start = (input: ArtifactNew) => userText(options, input);
  const open = (id: string, wanted: ArtifactOpen) => show(store, read(id), wanted);
  return { create, read, document, change, start, open, remove };
}
