import type { DatabasePort, SessionId, Snapshot, Task } from '../contracts';
import type { Kernel } from '../kernel';
import { openTasks, taskNotices, taskOrder, workingTasks } from '../sqlite-schema';
import { parseRecord } from '../validation';

type Row = { value: string };

export class TaskQueries {
  constructor(
    private readonly db: DatabasePort,
    private readonly records: Pick<Kernel, 'matchRecords'>,
  ) {}
  taskPage(id: SessionId, limit: number, offset: number): { tasks: Task[]; total: number } {
    return this.db.transaction(() => {
      const { total } = this.db
        .query(
          "SELECT count(*) AS total FROM records INDEXED BY records_kind WHERE session_id=? AND kind='task'",
        )
        .get(id) as { total: number };
      const rows = this.db
        .query(
          `SELECT value FROM records INDEXED BY records_task_order
        WHERE session_id=? AND kind='task' ORDER BY ${taskOrder} LIMIT ? OFFSET ?`,
        )
        .all(id, limit, offset) as Row[];
      const tasks = rows.map(({ value }) => parseRecord(JSON.parse(value)) as Task);
      return { tasks, total };
    });
  }
  hasWorkingTasks(id: SessionId): boolean {
    return !!this.db
      .query(
        `SELECT 1 FROM records INDEXED BY records_working_tasks WHERE session_id=? AND ${workingTasks} AND state<>'waiting_input' LIMIT 1`,
      )
      .get(id);
  }
  runningTaskIds(id: SessionId): string[] {
    const rows = this.db
      .query(
        `SELECT id FROM records INDEXED BY records_working_tasks WHERE session_id=? AND ${workingTasks} AND state='running'`,
      )
      .all(id) as { id: string }[];
    return rows.map((row) => row.id);
  }
  pendingNotices(id: SessionId): Snapshot['tasks'] {
    return this.records.matchRecords(id, taskNotices, [], 'records_task_notices');
  }
  openTasks(id: SessionId): Snapshot['tasks'] {
    return this.records.matchRecords(id, openTasks, [], 'records_open_tasks');
  }
}
