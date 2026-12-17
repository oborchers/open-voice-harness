import { parseId } from './contracts';
import type {
  Call,
  DatabasePort,
  Record as StateRecord,
  RemoteMcpTask,
  SessionId,
  ToolCallData,
  UserTranscriptProof,
} from './contracts';
import { ToolCallData as validData } from './generated/validators.js';

const unfinished = "kind='call' AND state IN ('requested','running','waiting_input')";
const open = `kind='call' AND json_extract(value,'$.data.remoteTask.state') IN ('dispatching','working','input_required')`;

type JournaledCall = Omit<Call, 'data'> & { data: ToolCallData };

function decode(call: Call): JournaledCall {
  const data: unknown = call.data;
  if (!validData(data)) throw new Error('Invalid persisted tool call');
  return { ...call, data };
}

export class RemoteMcpJournal {
  constructor(
    private readonly store: {
      record(id: string): StateRecord | undefined;
      putRecord(record: StateRecord): void;
    },
    private readonly db: DatabasePort,
  ) {}
  read(sessionId: SessionId, id: string) {
    if (!id.startsWith('call_')) return;
    const call = this.store.record(parseId('call', id)) as Call | undefined;
    if (call?.sessionId === sessionId) return decode(call);
  }
  save(call: JournaledCall, task?: RemoteMcpTask): void {
    const { result, ...data } = call.data;
    delete data.remoteTask;
    this.store.putRecord({
      ...call,
      data: {
        ...data,
        ...(result ? { result: { ...result } } : {}),
        ...(task ? { remoteTask: task } : {}),
      },
    });
  }
  recordProof(proof: UserTranscriptProof): void {
    const call = this.read(proof.sessionId, proof.callId);
    if (!call) throw new Error('MCP tool call is missing from the journal');
    const prior = call.data.userTranscript;
    if (prior) {
      if (JSON.stringify(prior) !== JSON.stringify(proof))
        throw new Error('MCP tool call transcript proof changed');
      return;
    }
    this.save({ ...call, data: { ...call.data, userTranscript: proof } }, call.data.remoteTask);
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
  pending(sessionId: SessionId, limit = -1, offset = 0): JournaledCall[] {
    const rows = this.db
      .query(
        `SELECT value FROM records WHERE session_id=? AND ${open}
      ORDER BY id LIMIT ? OFFSET ?`,
      )
      .all(sessionId, limit, offset) as { value: string }[];
    return rows.map(({ value }) => decode(JSON.parse(value) as Call));
  }
  /** Unfinished voice calls of conversations outside `loaded` that no open remote task recovers. */
  orphans(folder: string, loaded: readonly SessionId[]): Call[] {
    const rows = this.db
      .query(
        `SELECT value FROM records WHERE ${unfinished} AND json_extract(value,'$.data.scope') LIKE 'live:%'
      AND coalesce((${open}),0)=0 AND session_id IN (SELECT id FROM sessions WHERE folder=?)
      AND session_id NOT IN (SELECT value FROM json_each(?))`,
      )
      .all(folder, JSON.stringify(loaded)) as { value: string }[];
    return rows.map(({ value }) => JSON.parse(value) as Call);
  }
  hasRunning(sessionId: SessionId): boolean {
    return !!this.db
      .query(
        `SELECT 1 FROM records WHERE session_id=? AND ${open}
        AND json_extract(value,'$.data.remoteTask.state') <> 'input_required' LIMIT 1`,
      )
      .get(sessionId);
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
