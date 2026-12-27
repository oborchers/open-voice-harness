import { textPage } from '../contracts';
import type {
  AcpOutputEntry,
  AttachmentId,
  ConversationId,
  DatabasePort,
  Scheduler,
  SessionId,
  TaskId,
  TranscriptAttachment,
} from '../contracts';
import { deletedFile } from '../deleted-file';
import { acpReturnedFile, readAcpFrame, type AcpFrame, type ReturnedFile } from './result-file';

// Keep the pending writer and page reads bounded independently of total history.
const batchSize = 64_000;
const chunkSize = 4096;
const pageSize = 16_000;

type Chunk = { start: number; value: string };
type FileMetadata = { id: AttachmentId; name: string; mediaType: string };
type PendingOutput = {
  header: string;
  payload: string;
  file?: Pick<ReturnedFile, 'name' | 'mediaType'>;
};

const contentOf = (file: ReturnedFile) => ('text' in file ? file.text : file.base64);

/** Whether this line replays a file of that content. A blanked line holds nothing. */
function replayOf(line: string, content: string): boolean {
  if (!line.trim()) return false;
  const entry = JSON.parse(line) as AcpOutputEntry;
  if (entry.phase !== 'history') return false;
  const file = acpReturnedFile({ ...entry, phase: 'turn' });
  return !!file && contentOf(file) === content;
}

/** Separate from the event feed, which only receives the task's short status projection. */
export class AcpOutput {
  constructor(private readonly db: DatabasePort) {}
  writer(taskId: TaskId, scheduler: Scheduler) {
    let pending: PendingOutput[] = [];
    let size = 0;
    let cancel: (() => void) | undefined;
    const flush = () => {
      cancel?.();
      cancel = undefined;
      if (!pending.length) return;
      this.append(taskId, pending);
      pending = [];
      size = 0;
    };
    return {
      write: ({ phase, ...data }: AcpOutputEntry) => {
        // Store the phase separately so live and replay entries can share their payload.
        const header = '{"phase":' + JSON.stringify(phase);
        const body = JSON.stringify(data);
        const suffix = body.length > 2 ? ',' + body.slice(1) : '}';
        const payload = suffix + '\n';
        const file = acpReturnedFile({ phase, ...data });
        pending.push({
          header,
          payload,
          ...(file ? { file: { name: file.name, mediaType: file.mediaType } } : {}),
        });
        size += header.length + payload.length;
        if (size >= batchSize) flush();
        else cancel ??= scheduler.after(0, flush);
      },
      flush,
    };
  }
  private append(taskId: TaskId, entries: PendingOutput[]): void {
    this.db.transaction(() => {
      let start = this.total(taskId);
      const put = this.db.query('INSERT INTO acp_output VALUES(?,?,?,?)');
      const find = this.db.query('SELECT id FROM acp_output_text WHERE value=?');
      const insert = this.db.query('INSERT INTO acp_output_text(value) VALUES(?) RETURNING id');
      const index = this.db.query(
        'INSERT INTO acp_result_files(task_id,start,end,name,media_type) VALUES(?,?,?,?,?)',
      );
      const appendChunks = (value: string) => {
        for (let cursor = 0; cursor < value.length;) {
          const part = textPage(value, cursor, chunkSize);
          const size = part.text.length;
          const { id } = (find.get(part.text) ?? insert.get(part.text)) as { id: number };
          put.run(taskId, start, start + size, id);
          start += size;
          cursor = part.end;
        }
      };
      for (const { header, payload, file } of entries) {
        const offset = start;
        appendChunks(header);
        appendChunks(payload);
        if (file) index.run(taskId, offset, start, file.name, file.mediaType);
      }
    });
  }
  files(session: SessionId, conversation: ConversationId, taskId: TaskId): TranscriptAttachment[] {
    const files = this.db
      .query(
        `SELECT f.id, f.name, f.media_type AS mediaType
       FROM acp_result_files AS f JOIN records AS r ON r.id=f.task_id
       WHERE r.session_id=? AND f.task_id=? ORDER BY f.start`,
      )
      .all(session, taskId) as FileMetadata[];
    return files.map(({ id, name, mediaType }) => {
      // A deleted file keeps its place in the answer and nothing else.
      if (!mediaType) return deletedFile(id);
      return {
        name,
        mediaType,
        kind: mediaType.startsWith('image/') ? 'image' : 'file',
        reference: `/v1/conversations/${conversation}/attachments/${id}`,
      };
    });
  }
  /**
   * Blanks the frame that holds a result file, and every replay of the same content as history
   * in an output of this conversation. The offsets stay as they were, so the pages keep their
   * places. True when there was such a file.
   */
  removeFile(session: SessionId, id: AttachmentId): boolean {
    return this.db.transaction(() => {
      const frame = this.frame(session, id);
      if (!frame) return false;
      const file = acpReturnedFile(readAcpFrame(this.db, frame))!;
      for (const found of [frame, ...this.replays(session, contentOf(file))]) this.blank(found);
      this.db.query("UPDATE acp_result_files SET name='',media_type='' WHERE id=?").run(id);
      return true;
    });
  }
  /** A resumed agent session repeats earlier answers. Such a frame is no file of its own. */
  private replays(session: SessionId, content: string): AcpFrame[] {
    const rows = this.db
      .query(
        `SELECT p.task_id AS taskId, p.start, p.end, t.value FROM acp_output AS p
         JOIN acp_output_text AS t ON t.id=p.text_id JOIN records AS r ON r.id=p.task_id
         WHERE r.session_id=? ORDER BY p.task_id, p.start`,
      )
      .all(session) as (AcpFrame & { value: string })[];
    const found: AcpFrame[] = [];
    let line = '';
    let start = 0;
    for (const row of rows) {
      if (!line) start = row.start;
      line += row.value;
      // Every entry ends its line, and JSON holds no other line break.
      if (!line.endsWith('\n')) continue;
      if (replayOf(line, content)) found.push({ taskId: row.taskId, start, end: row.end });
      line = '';
    }
    return found;
  }
  private blank({ taskId, start, end }: AcpFrame): void {
    const chunks = this.db
      .query(
        `SELECT p.start, p.text_id AS id, t.value FROM acp_output AS p
         JOIN acp_output_text AS t ON t.id=p.text_id
         WHERE p.task_id=? AND p.start>=? AND p.start<? ORDER BY p.start`,
      )
      .all(taskId, start, end) as (Chunk & { id: number })[];
    for (const chunk of chunks) {
      const blank = chunk.value.replace(/[^\n]/g, ' ');
      const known = this.db.query('SELECT id FROM acp_output_text WHERE value=?').get(blank);
      const { id } = (known ??
        this.db.query('INSERT INTO acp_output_text(value) VALUES(?) RETURNING id').get(blank)) as {
        id: number;
      };
      this.db
        .query('UPDATE acp_output SET text_id=? WHERE task_id=? AND start=?')
        .run(id, taskId, chunk.start);
    }
    // Chunks are shared between outputs; only those that nothing uses any more go.
    const drop = this.db.query(
      `DELETE FROM acp_output_text WHERE id=?1
        AND NOT EXISTS (SELECT 1 FROM acp_output WHERE text_id=?1)`,
    );
    for (const { id } of chunks) drop.run(id);
  }
  private frame(session: SessionId, id: AttachmentId): AcpFrame | undefined {
    const frame = this.db
      .query(
        `SELECT f.task_id AS taskId, f.start, f.end
         FROM acp_result_files AS f JOIN records AS r ON r.id=f.task_id
         WHERE f.id=? AND r.session_id=? AND f.media_type<>''`,
      )
      .get(id, session) as AcpFrame | null;
    return frame ?? undefined;
  }
  /** The topic of the task that returned this file, if it has one. */
  fileTopic(session: SessionId, id: AttachmentId): string | undefined {
    const row = this.db
      .query(
        `SELECT json_extract(r.value,'$.data.topic') AS topic
         FROM acp_result_files AS f JOIN records AS r ON r.id=f.task_id
         WHERE f.id=? AND r.session_id=?`,
      )
      .get(id, session) as { topic: string | null } | null;
    return row?.topic ?? undefined;
  }
  download(session: SessionId, id: AttachmentId): ReturnedFile | undefined {
    return this.db.transaction(() => {
      const frame = this.frame(session, id);
      if (!frame) return;
      const file = acpReturnedFile(readAcpFrame(this.db, frame));
      if (!file) throw new Error('Invalid indexed agent result file');
      return file;
    });
  }
  page(taskId: TaskId, offset = 0, length = pageSize) {
    return this.db.transaction(() => {
      const total = this.total(taskId);
      const start = Math.min(offset, total);
      const size = Math.min(length, pageSize);
      const chunks = this.db
        .query(
          `SELECT p.start, t.value FROM acp_output AS p JOIN acp_output_text AS t ON t.id=p.text_id
         WHERE p.task_id=? AND p.start>=COALESCE(
           (SELECT start FROM acp_output WHERE task_id=? AND start<=? ORDER BY start DESC LIMIT 1), ?
         ) AND p.start<? ORDER BY p.start`,
        )
        .all(taskId, taskId, start, start, start + size + 2) as Chunk[];
      const first = chunks[0]?.start ?? start;
      const part = textPage(chunks.map((chunk) => chunk.value).join(''), start - first, size);
      const end = first + part.end;
      return {
        output: part.text,
        total,
        nextOffset: end < total ? end : null,
        outputTruncated: end < total,
        view: 'acp' as const,
      };
    });
  }
  private total(taskId: TaskId): number {
    const last = this.db
      .query('SELECT end FROM acp_output WHERE task_id=? ORDER BY start DESC LIMIT 1')
      .get(taskId) as { end: number } | null;
    return last?.end ?? 0;
  }
}
