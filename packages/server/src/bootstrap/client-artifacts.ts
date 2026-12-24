import { announceText, type Messages, type Store } from '@ovh/core';
import { InputError, parseId } from '@ovh/core/contracts';
import type {
  Artifact,
  ArtifactCreate,
  ArtifactRefusal,
  SessionId,
  TranscriptToolEvent,
} from '@ovh/core/contracts';
import { identity } from '../platform/runtime';
import type { ArtifactSender, ClientArtifacts } from '../ingress/artifact-client';

interface Options {
  store: Store;
  folder: string;
  /** The conversation the user has in front of them when no call says otherwise. */
  current(): SessionId;
  use<R>(id: SessionId, operation: (runtime: { agentControl: { messages: Messages } }) => R): R;
}

class Refused extends Error {
  constructor(readonly problem: Omit<ArtifactRefusal, 'artifact'>) {
    super(problem.error);
  }
}

/** A call that is running now. Hangup and a lost connection end it for new announcements. */
function inCall(store: Store, session: SessionId): boolean {
  const { callId, betweenCalls } = store.voice.callState(session);
  return callId !== '' && !betweenCalls;
}

/** The card of a new text. Returns what starts its announcement once the text is stored. */
function arrive(options: Options, sender: ArtifactSender, artifact: Artifact) {
  const { store } = options;
  const { id: artifactId, sessionId, state, data } = artifact;
  const card: TranscriptToolEvent = {
    kind: 'tool_result',
    tool: 'artifact_create',
    source: sender.name,
    title: data.title,
    state: 'completed',
    artifactId,
  };
  if (!inCall(store, sessionId)) {
    const entry = { role: 'agent', origin: 'agent', hearing: 'received', text: '' } as const;
    store.transcript(sessionId, { ...entry, toolEvent: card });
    return;
  }
  const messages = options.use(sessionId, (runtime) => runtime.agentControl.messages);
  const shown = state === 'open' ? 'on screen' : 'in the conversation, not opened';
  const text = `New text ${shown}: "${data.title}" (${artifactId}).`;
  announceText(messages, { sender: sender.name, text, artifactId, card });
  // The silent context with the text is queued first. The announcement follows it.
  return () => queueMicrotask(() => messages.ports.attention.ready('pause'));
}

/** Texts that other senders put on screen or change. The revision rule is the model's own. */
export function clientArtifacts(options: Options): ClientArtifacts {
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
    const id = parseId('art', identity.next('art'));
    let announce: (() => void) | undefined;
    const made = store.mutate(scope('create', sender), key ?? id, JSON.stringify(content), () => {
      const session = store.conversations.get(folder, content.conversation_id).sessionId;
      // It never covers an open text, and only opens where the user is.
      const inFront = options.current() === session || inCall(store, session);
      const artifact = store.artifacts.create(session, {
        id,
        title: content.title,
        text: content.text,
        changedBy: author(sender),
        closed: !inFront || !!store.artifacts.current(session),
      });
      announce = arrive(options, sender, artifact);
      return artifact.id;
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
      throw new InputError('Give exactly one of edits and text');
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

  return { create, read, change, remove };
}
