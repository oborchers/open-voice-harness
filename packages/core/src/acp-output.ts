import { textPage } from './contracts';
import type { AcpOutputEntry, DatabasePort, Scheduler, TaskId } from './contracts';

// Keep the pending writer and page reads bounded independently of total history.
const batchSize = 64_000;
const chunkSize = 4096;
const pageSize = 16_000;

type Chunk = { start: number; value: string };

/** Separate from the event feed, which only receives the task's short status projection. */
export class AcpOutput {
  constructor(private readonly db: DatabasePort) {}
  writer(taskId: TaskId, scheduler: Scheduler) {
    let pending: string[] = [];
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
        pending.push(header, payload);
        size += header.length + payload.length;
        if (size >= batchSize) flush();
        else cancel ??= scheduler.after(0, flush);
      },
      flush,
    };
  }
  private append(taskId: TaskId, entries: string[]): void {
    this.db.transaction(() => {
      let start = this.total(taskId);
      const put = this.db.query('INSERT INTO acp_output VALUES(?,?,?,?)');
      const find = this.db.query('SELECT id FROM acp_output_text WHERE value=?');
      const insert = this.db.query('INSERT INTO acp_output_text(value) VALUES(?) RETURNING id');
      for (const entry of entries) {
        for (let cursor = 0; cursor < entry.length;) {
          const part = textPage(entry, cursor, chunkSize);
          const size = part.text.length;
          const { id } = (find.get(part.text) ?? insert.get(part.text)) as { id: number };
          put.run(taskId, start, start + size, id);
          start += size;
          cursor = part.end;
        }
      }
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
