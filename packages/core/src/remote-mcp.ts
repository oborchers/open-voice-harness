import { parseId } from './contracts';
import type { Call, DatabasePort, RemoteMcpTask, SessionId } from './contracts';
import { ToolCallData as validData } from './generated/validators.js';
import type { Store } from './store';

const open = `kind='call' AND json_extract(value,'$.data.remoteTask.state') IN ('dispatching','working','input_required')`;

export class RemoteMcpJournal {
  constructor(
    private readonly store: Store,
    private readonly db: DatabasePort,
  ) {}
  read(sessionId: SessionId, id: string) {
    if (!id.startsWith('call_')) return;
    const call = this.store.record(parseId('call', id)) as Call | undefined;
    if (call?.sessionId === sessionId && validData(call.data)) return call;
  }
  save(call: Call, task?: RemoteMcpTask): void {
    const value: unknown = call.data;
    if (!validData(value)) throw new Error('Invalid persisted tool call');
    const { result, ...data } = value;
    if (task) data.remoteTask = task;
    else delete data.remoteTask;
    this.store.putRecord({
      ...call,
      data: { ...data, ...(result ? { result: { ...result } } : {}) },
    });
  }
  task(call: Call): RemoteMcpTask | undefined {
    if (validData(call.data)) return call.data.remoteTask;
  }
  owners(folder: string): SessionId[] {
    const rows = this.db
      .query(
        `SELECT DISTINCT session_id AS id FROM records WHERE ${open}
      AND session_id IN (SELECT id FROM sessions WHERE folder=?)`,
      )
      .all(folder);
    return (rows as { id: SessionId }[]).map(({ id }) => id);
  }
  pending(sessionId: SessionId, limit = -1, offset = 0): Call[] {
    const rows = this.db
      .query(
        `SELECT value FROM records WHERE session_id=? AND ${open}
      ORDER BY id LIMIT ? OFFSET ?`,
      )
      .all(sessionId, limit, offset) as { value: string }[];
    return rows.map(({ value }) => JSON.parse(value) as Call);
  }
  known(sessionId: SessionId, task: RemoteMcpTask): Call['id'] | undefined {
    const row = this.db
      .query(
        `SELECT id FROM records WHERE session_id=? AND kind='call'
      AND json_extract(value,'$.data.remoteTask.server')=? AND json_extract(value,'$.data.remoteTask.account')=?
      AND json_extract(value,'$.data.remoteTask.taskId')=? LIMIT 1`,
      )
      .get(sessionId, task.server, task.account, task.taskId!) as { id: Call['id'] } | null;
    return row?.id;
  }
}
