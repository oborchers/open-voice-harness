import type {
  AttachmentId,
  Message,
  Record as StateRecord,
  SessionId,
  TranscriptAttachment,
  TranscriptEntry,
} from './contracts';
import type { AcpOutput } from './agent-task';
import type { Conversations } from './conversation';
import type { Kernel } from './kernel';
import { deletedFile } from './deleted-file';
import { jsonObject } from './json';

const deletedNote = 'A file of this conversation was deleted.';

export interface FilePorts {
  kernel: Pick<Kernel, 'matchRecords'>;
  conversations: Pick<Conversations, 'history' | 'rewrite' | 'forgetModelAttachment'>;
  acpOutput: Pick<AcpOutput, 'removeFile'>;
}

/** What still named the file, as it has to be stored and reported again. */
export interface FileTraces {
  entries: TranscriptEntry[];
  notices: StateRecord[];
  /** An agent's result showed it, which keeps its place in that answer. */
  result: boolean;
}

const names = (id: AttachmentId) => (attachment: TranscriptAttachment) =>
  attachment.reference.endsWith(`/attachments/${id}`);

/** A message keeps its wording and says that a file it came with is gone. */
function rewriteEntries(
  ports: FilePorts,
  session: SessionId,
  id: AttachmentId,
  done: ReadonlySet<number>,
): TranscriptEntry[] {
  const named = ports.conversations
    .history(session)
    .filter((entry) => !done.has(entry.sequence) && entry.attachments?.some(names(id)));
  return named.map((entry) => {
    const attachments = entry.attachments!.map((item) =>
      names(id)(item) ? deletedFile(id) : item,
    );
    const next = { ...entry, attachments };
    const model = entry.toolDelivery ? '' : entry.text || deletedNote;
    ports.conversations.rewrite(session, next, { role: entry.role, text: model });
    return next;
  });
}

function withoutFile(notice: Message, id: AttachmentId): Message | undefined {
  const data = { ...jsonObject(notice.data) };
  const files = Array.isArray(data['files']) ? data['files'] : [];
  const kept = files.filter((file) => jsonObject(file)['file_id'] !== id);
  if (kept.length === files.length) return;
  if (kept.length) data['files'] = kept;
  else delete data['files'];
  return { ...notice, data };
}

/** Takes the file out of everything that names it, besides the artifact that shows it. */
export function removeFileTraces(
  ports: FilePorts,
  session: SessionId,
  id: AttachmentId,
  done: ReadonlySet<number>,
): FileTraces {
  ports.conversations.forgetModelAttachment(session, id);
  return {
    entries: rewriteEntries(ports, session, id, done),
    notices: ports.kernel
      .matchRecords<Message>(session, "kind='msg'")
      .flatMap((notice) => withoutFile(notice, id) ?? []),
    result: ports.acpOutput.removeFile(session, id),
  };
}
