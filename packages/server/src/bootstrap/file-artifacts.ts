import type { Store } from '@ovh/core';
import { allowsMediaType, parseId, playableMedia } from '@ovh/core/contracts';
import type {
  Artifact,
  ArtifactData,
  ArtifactFile,
  AttachmentId,
  Event,
  SessionId,
  TranscriptAttachment,
  TranscriptEntry,
} from '@ovh/core/contracts';
import type { AttachmentFiles } from '../platform/attachments';
import { readableDocument } from '../platform/document-text';
import { identity } from '../platform/runtime';

const summaryCharacters = 600;

/** The start of the text that was read from a file, for a file that came without a summary. */
function summary(text: string | undefined): string {
  return Array.from((text ?? '').slice(0, summaryCharacters * 2))
    .slice(0, summaryCharacters)
    .join('');
}

/** The files with a sheet of their own: documents to read and media to play. */
function hasSheet(mediaType: string): boolean {
  return readableDocument(mediaType) || playableMedia(mediaType);
}

/** A complete file of the conversation with a sheet, as an artifact names it. */
export function sheetFile(
  files: AttachmentFiles,
  session: SessionId,
  id: AttachmentId,
): (ArtifactFile & { sender?: string }) | undefined {
  if (files.availability(session, id) !== 'available') return;
  const { name, mediaType, size, sender } = files.metadata(session, id);
  if (!hasSheet(mediaType)) return;
  return { id, name, mediaType, size, ...(sender ? { sender } : {}) };
}

interface Creation {
  store: Store;
  files: AttachmentFiles;
  session: SessionId;
}

/** The one artifact of a file. It is stored closed and never opens by itself. */
export function createFileArtifact(
  { store, files, session }: Creation,
  file: ArtifactFile,
  given: {
    title?: string;
    text?: string;
    topic?: string;
    changedBy: ArtifactData['changedBy'];
    quiet?: boolean;
  },
): Artifact {
  const { id, name, mediaType, size } = file;
  const { title, text, topic, changedBy, quiet } = given;
  return store.artifacts.create(session, {
    id: parseId('art', identity.next('art')),
    title: title ?? name,
    text: text?.trim() ? text : summary(files.text(session, id)),
    file: { id, name, mediaType, size },
    ...(topic ? { topic } : {}),
    changedBy,
    closed: true,
    ...(quiet ? { quiet } : {}),
  });
}

const local =
  /^\/v1\/conversations\/conv_[0-9A-HJKMNP-TV-Z]{26}\/attachments\/(upl_[0-9A-HJKMNP-TV-Z]{26})$/;

interface Options {
  store: Store;
  files: AttachmentFiles;
  folder: string;
}

/**
 * Every PDF, HTML, audio or video file that appears in a conversation gets its artifact: one that the user
 * sent, one that came with a message and one that an agent's result holds.
 */
export function followFiles(options: Options): () => void {
  let stopped = false;
  const unsubscribe = options.store.subscribe((event: Event) => {
    if (event.type !== 'conversation.transcript') return;
    const entry = event.data as unknown as TranscriptEntry;
    if (!entry.attachments?.length && !entry.taskId) return;
    // The entry is reported inside its writing transaction. Follow after it.
    queueMicrotask(() => {
      // By then the runtime or the conversation can be gone. The file then stays a download.
      if (!stopped) follow(options, event.sessionId, entry).catch(() => undefined);
    });
  });
  return () => {
    stopped = true;
    unsubscribe();
  };
}

async function follow(options: Options, session: SessionId, entry: TranscriptEntry): Promise<void> {
  if (options.store.session(session).folder !== options.folder) return;
  for (const attachment of entry.attachments ?? []) appeared(options, session, entry, attachment);
  if (entry.toolEvent && entry.taskId) await results(options, session, entry);
}

/** A file that a message names. A sender other than the user keeps the name. */
function appeared(
  options: Options,
  session: SessionId,
  entry: TranscriptEntry,
  { reference }: TranscriptAttachment,
): void {
  const { store, files } = options;
  const id = local.exec(reference)?.[1] as AttachmentId | undefined;
  if (!id || store.artifacts.forFile(session, id)) return;
  const file = sheetFile(files, session, id);
  if (!file) return;
  // A message names who sent it; a file of a tool result still names who uploaded it.
  const sender = entry.role === 'user' ? undefined : (entry.sender ?? file.sender);
  createFileArtifact({ store, files, session }, file, {
    changedBy: sender ? { kind: 'client', name: sender } : { kind: 'user' },
    quiet: true,
  });
}

/** Result files live in the database. One with a sheet is stored like an upload. */
async function results(options: Options, session: SessionId, entry: TranscriptEntry) {
  const { store } = options;
  const conversation = entry.conversationId;
  for (const found of store.acpOutput.files(session, conversation, entry.taskId!)) {
    const id = local.exec(found.reference)?.[1] as AttachmentId | undefined;
    if (!id || !hasSheet(found.mediaType!) || store.artifacts.forFile(session, id)) continue;
    await keepResult(options, session, id, entry.toolEvent?.source);
  }
}

/** The bytes of one result file, unless an upload would refuse it. */
function resultBytes({ store, files }: Options, session: SessionId, id: AttachmentId) {
  const returned = store.acpOutput.download(session, id);
  if (!returned) return;
  const bytes =
    'text' in returned
      ? Buffer.from(returned.text, 'utf8')
      : Buffer.from(returned.base64, 'base64');
  const { maxBytes } = files.policy;
  // One that is refused stays a plain download.
  if (
    !bytes.length ||
    bytes.length > maxBytes! ||
    !allowsMediaType(files.policy, returned.mediaType)
  )
    return;
  return { bytes, name: returned.name, mediaType: returned.mediaType };
}

async function keepResult(
  options: Options,
  session: SessionId,
  id: AttachmentId,
  sender: string | undefined,
): Promise<void> {
  const { store, files } = options;
  try {
    const result = resultBytes(options, session, id);
    if (!result) return;
    const { bytes, ...input } = result;
    files.keep(session, id, { ...input, ...(sender && { sender }) }, bytes);
    await files.extract(session, id);
    const file = sheetFile(files, session, id);
    if (!file || store.artifacts.forFile(session, id)) return;
    const changedBy = sender
      ? { kind: 'client' as const, name: sender }
      : { kind: 'model' as const };
    createFileArtifact({ store, files, session }, file, { changedBy, quiet: true });
  } catch {
    // Deleted meanwhile, with the file or the conversation. The result keeps its download.
  }
}
