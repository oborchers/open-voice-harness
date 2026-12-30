import type { ActiveVoiceTool, Call, DatabasePort, SessionId, ToolCallData } from '../contracts';
import { activeVoiceTool } from '../contracts';
import { parseRecord } from '../validation';
import type { Kernel } from '../kernel';
import { actionableCalls, liveCalls, unfinishedCalls } from '../sqlite-schema';

/** Tool activity is independent of the voice connection that observes it. */
export class ToolCallQueries {
  constructor(
    private readonly db: DatabasePort,
    private readonly records: Pick<Kernel, 'matchRecords' | 'transaction'>,
  ) {}
  callByKey(
    id: SessionId,
    input: Pick<ToolCallData, 'taskId' | 'scope' | 'providerCallId'>,
  ): Call | undefined {
    const row = this.db
      .query(
        `SELECT value FROM records INDEXED BY records_call_key WHERE session_id=? AND kind='call'
        AND coalesce(json_extract(value,'$.data.taskId'),'')=? AND json_extract(value,'$.data.scope')=?
        AND json_extract(value,'$.data.providerCallId')=?`,
      )
      .get(id, input.taskId ?? '', input.scope, input.providerCallId) as { value: string } | null;
    return row ? (parseRecord(JSON.parse(row.value)) as Call) : undefined;
  }
  interruptedCalls(id: SessionId, all: boolean, taskId?: ToolCallData['taskId']): Call[] {
    const predicate = `${unfinishedCalls}${all ? '' : " AND coalesce(json_extract(value,'$.data.taskId'),'')=? AND json_type(value,'$.data.typedMessageId') IS NULL"}`;
    return this.records.matchRecords<Call>(
      id,
      predicate,
      all ? [] : [taskId ?? ''],
      'records_unfinished_calls',
    );
  }
  hasLiveCalls(id: SessionId): boolean {
    return !!this.db
      .query(
        `SELECT 1 FROM records INDEXED BY records_live_calls WHERE session_id=? AND ${liveCalls}
           AND json_extract(value,'$.data.deferred') IS NULL LIMIT 1`,
      )
      .get(id);
  }
  /** A voice call that runs while the model waits for it, so not one moved to the background. */
  hasRunningVoiceCalls(id: SessionId): boolean {
    return !!this.db
      .query(
        `SELECT 1 FROM records INDEXED BY records_live_calls WHERE session_id=? AND ${liveCalls}
           AND state='running' AND json_extract(value,'$.data.scope') LIKE 'live:%'
           AND json_extract(value,'$.data.deferred') IS NULL LIMIT 1`,
      )
      .get(id);
  }
  /** A voice call that is journalled and still waits for its turn to run. */
  hasQueuedVoiceCalls(id: SessionId): boolean {
    return !!this.db
      .query(
        `SELECT 1 FROM records INDEXED BY records_live_calls WHERE session_id=? AND ${liveCalls}
           AND state='requested' AND json_extract(value,'$.data.scope') LIKE 'live:%' LIMIT 1`,
      )
      .get(id);
  }
  /**
   * A call started since then whose answer is still outstanding: moved to the background, or a
   * remote MCP task that works. A task that asks the caller or has an unknown outcome is not.
   */
  awaitsAnswerSince(id: SessionId, since: string): boolean {
    return !!this.db
      .query(
        `SELECT 1 FROM records INDEXED BY records_live_calls WHERE session_id=? AND ${liveCalls}
           AND state='running' AND json_extract(value,'$.data.scope') LIKE 'live:%'
           AND json_extract(value,'$.data.deferred') IS NOT NULL
           AND json_extract(value,'$.data.startedAt')>=?
         UNION ALL SELECT 1 FROM records WHERE session_id=? AND kind='call'
           AND json_extract(value,'$.data.remoteTask.state') IN ('dispatching','working')
           AND julianday(coalesce(json_extract(value,'$.data.startedAt'),
             json_extract(value,'$.data.remoteTask.createdAt')))>=julianday(?)
         LIMIT 1`,
      )
      .get(id, since, id, since);
  }
  activeTools(id: SessionId): ActiveVoiceTool[] {
    const rows = this.db
      .query(
        `SELECT value FROM records INDEXED BY records_live_calls WHERE session_id=? AND ${liveCalls}`,
      )
      .all(id) as { value: string }[];
    return rows.flatMap(({ value }) => activeVoiceTool(JSON.parse(value) as Call) ?? []);
  }
  calls(id: SessionId): Call[] {
    return this.records.matchRecords<Call>(id, "kind='call'");
  }
  actionableCalls(id: SessionId): Call[] {
    return this.records.matchRecords<Call>(id, actionableCalls, [], 'records_actionable_calls');
  }
  taskCalls(id: SessionId, taskId: ToolCallData['taskId']): Call[] {
    return this.records.matchRecords<Call>(
      id,
      "kind='call' AND json_type(value,'$.data.result') IS NOT NULL AND json_extract(value,'$.data.taskId') IS ?",
      [taskId ?? null],
      'records_call_results',
    );
  }
  hostedOnce(id: SessionId, resultId: string, work: () => void): void {
    this.records.transaction(() => {
      const added = this.db
        .query('INSERT INTO hosted_results VALUES(?,?) ON CONFLICT DO NOTHING RETURNING id')
        .get(id, resultId);
      if (added) work();
    });
  }
}

export function removeHostedResults(db: DatabasePort, id: SessionId): void {
  db.query('DELETE FROM hosted_results WHERE session_id=?').run(id);
}
