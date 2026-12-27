import type { DatabasePort, SessionId, Task, TaskId } from '../contracts';
import { parseRecord } from '../validation';

/** Reads over the tasks that sessions take themselves, across the conversations of a folder. */
export class MailboxQueries {
  constructor(private readonly db: DatabasePort) {}
  /** Waiting and taken tasks of the folder, oldest first. */
  open(folder: string): Task[] {
    const rows = this.db
      .query(
        `SELECT r.value FROM records r JOIN sessions s ON s.id=r.session_id
         WHERE s.folder=? AND r.kind='task' AND r.state IN ('queued','running','waiting_input')
           AND json_extract(r.value,'$.data.mailbox') IS NOT NULL
         ORDER BY json_extract(r.value,'$.data.createdAt'), r.id`,
      )
      .all(folder) as { value: string }[];
    return rows.map(({ value }) => parseRecord(JSON.parse(value)) as Task);
  }
  /**
   * The taken tasks of a session that nothing has answered yet, oldest first. A restart or a
   * cancellation leaves such a task unknown, and its answer still counts.
   */
  held(folder: string, agent: string, holder: string): Task[] {
    const rows = this.db
      .query(
        `SELECT r.value FROM records r JOIN sessions s ON s.id=r.session_id
         WHERE s.folder=? AND r.kind='task' AND r.state IN ('running','waiting_input','unknown')
           AND json_extract(r.value,'$.data.mailbox.takenBy') IS NOT NULL
           AND json_extract(r.value,'$.data.agent')=?
           AND json_extract(r.value,'$.data.backendSessionId')=?
           AND COALESCE(json_extract(r.value,'$.data.output'),'')=''
         ORDER BY json_extract(r.value,'$.data.createdAt'), r.id`,
      )
      .all(folder, agent, holder) as { value: string }[];
    return rows.map(({ value }) => parseRecord(JSON.parse(value)) as Task);
  }
  /** Whether a question about the task still waits for the user's answer. */
  asking(session: SessionId, task: TaskId): boolean {
    return Boolean(
      this.db
        .query(
          `SELECT 1 FROM records WHERE session_id=? AND kind='req' AND state='open'
             AND json_extract(value,'$.data.input.relatedTaskId')=?`,
        )
        .get(session, task),
    );
  }
  /** The work as it was submitted. It is kept in the transcript, not in the task. */
  prompt(session: SessionId, task: TaskId): string {
    const row = this.db
      .query(
        `SELECT json_extract(value,'$.toolEvent.detail') AS detail FROM transcript
         WHERE session_id=? AND json_extract(value,'$.taskId')=?
           AND json_extract(value,'$.toolEvent.kind')='agent_call'
           AND json_extract(value,'$.toolEvent.tool')='agent_submit'
         ORDER BY sequence LIMIT 1`,
      )
      .get(session, task) as { detail: string } | null;
    if (!row) throw new Error('Task text is missing');
    return row.detail;
  }
}
