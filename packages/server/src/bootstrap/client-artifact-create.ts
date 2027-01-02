import { announceText, type Messages, type Store } from '@ovh/core';
import { InputError, InvalidInput, parseId } from '@ovh/core/contracts';
import type {
  Artifact,
  ArtifactCreate,
  AttachmentId,
  SessionId,
  TranscriptToolEvent,
} from '@ovh/core/contracts';
import { identity } from '../platform/runtime';
import type { AttachmentFiles } from '../platform/attachments';
import { createFileArtifact, sheetFile } from './file-artifacts';
import type { ArtifactSender } from '../ingress/artifact-client';

export interface ClientArtifactOptions {
  store: Store;
  files: AttachmentFiles;
  folder: string;
  /** The conversation the user has in front of them when no call says otherwise. */
  current(): SessionId;
  use<R>(id: SessionId, operation: (runtime: { agentControl: { messages: Messages } }) => R): R;
}

/** A call that is running now. Hangup and a lost connection end it for new announcements. */
function inCall(store: Store, session: SessionId): boolean {
  const { callId, betweenCalls } = store.voice.callState(session);
  return callId !== '' && !betweenCalls;
}

/** The card of a new text. Returns what starts its announcement once the text is stored. */
function arrive(options: ClientArtifactOptions, sender: ArtifactSender, artifact: Artifact) {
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
  const text = `New ${data.file ? 'file' : 'text'} ${shown}: "${data.title}" (${artifactId}).`;
  announceText(messages, { sender: sender.name, text, artifactId, card });
  // The silent context with the text is queued first. The announcement follows it.
  return () => queueMicrotask(() => messages.ports.attention.ready('pause'));
}

interface Made {
  artifact: Artifact;
  /** False for a file that has its artifact already, which is not announced again. */
  fresh: boolean;
}

function newText(
  options: ClientArtifactOptions,
  session: SessionId,
  content: ArtifactCreate,
  sender: ArtifactSender,
): Made {
  const { store } = options;
  if (content.text === undefined) throw new InvalidInput('Give text or file_id');
  // It never covers an open text, and only opens where the user is.
  const inFront = options.current() === session || inCall(store, session);
  const artifact = store.artifacts.create(session, {
    id: parseId('art', identity.next('art')),
    title: content.title,
    text: content.text,
    ...(content.topic ? { topic: content.topic } : {}),
    changedBy: { kind: 'client', name: sender.name },
    closed: !inFront || !!store.artifacts.current(session),
  });
  return { artifact, fresh: true };
}

/** A file has one artifact. Naming it again returns that one. */
function fileArtifact(
  { store, files }: ClientArtifactOptions,
  session: SessionId,
  named: AttachmentId,
  content: ArtifactCreate,
  sender: ArtifactSender,
): Made {
  const existing = store.artifacts.forFile(session, named);
  if (existing) return { artifact: existing, fresh: false };
  const found = sheetFile(files, session, named);
  if (!found)
    throw new InputError(
      `This conversation has no PDF, HTML, audio or video file ${named}. Store it there with file_upload first, or name the conversation_id that file_upload returned.`,
    );
  const { title, text, topic } = content;
  const artifact = createFileArtifact({ store, files, session }, found, {
    title,
    ...(text === undefined ? {} : { text }),
    ...(topic ? { topic } : {}),
    changedBy: { kind: 'client', name: sender.name },
  });
  return { artifact, fresh: true };
}

/** Stores a new artifact inside the caller's write. Returns it with its announcement. */
export function createClientArtifact(
  options: ClientArtifactOptions,
  session: SessionId,
  content: ArtifactCreate,
  sender: ArtifactSender,
): { artifact: Artifact; announce?: (() => void) | undefined } {
  const { artifact, fresh } = content.file_id
    ? fileArtifact(options, session, content.file_id, content, sender)
    : newText(options, session, content, sender);
  return { artifact, announce: fresh ? arrive(options, sender, artifact) : undefined };
}
