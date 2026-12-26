import type { DatabasePort } from './contracts';
import { migrations, type Migration } from './migrations';

export const openTasks =
  "kind='task' AND state IN ('queued','accepted','starting','running','waiting_input','cancel_requested','unknown')";
export const workingTasks =
  "kind='task' AND state IN ('queued','accepted','starting','running','waiting_input')";
const terminalTask = "state IN ('completed','failed','cancelled')";
export const taskOrder = `${terminalTask}, CASE WHEN ${terminalTask} THEN json_extract(value,'$.data.finishedAt') END DESC, id DESC`;
export const openRequests = "kind='req' AND state='open'";
export const failedForwards = "kind='req' AND json_extract(value,'$.data.forward_failed')=1";
const queuedMessages = "kind='msg' AND state='queued'";
export const deliverableMessages = `${queuedMessages} AND json_extract(value,'$.data.callEnded') IS NULL AND json_extract(value,'$.data.deferred') IS NULL`;
export const automaticMessages = `${deliverableMessages} AND json_extract(value,'$.data.standalone') IS NULL`;
export const automaticRequests = `${openRequests} AND NOT EXISTS (
  SELECT 1 FROM records m WHERE m.id=json_extract(records.value,'$.data.input.details.messageId')
    AND m.session_id=records.session_id AND m.kind='msg'
    AND json_extract(m.value,'$.data.requestId')=records.id
    AND json_extract(m.value,'$.data.standalone')=1
)`;
export const noticeReplacementCandidates = `kind='msg' AND json_extract(value,'$.data.key')=?
  AND json_extract(value,'$.data.principal')=?
  AND json_extract(value,'$.data.taskId') IS ?
  AND json_extract(value,'$.data.type')='notify'
  AND state NOT IN ('expired','withdrawn','superseded')
  AND json_type(value,'$.data.noticeInvalidation') IS NULL`;
export const openMessages =
  "kind='msg' AND state NOT IN ('answered','expired','withdrawn','superseded') AND (json_extract(value,'$.data.type')='ask' OR state<>'accepted')";
export const liveCalls = "kind='call' AND state IN ('requested','running')";
export const unfinishedCalls = "kind='call' AND state IN ('requested','running','waiting_input')";
export const actionableCalls =
  "kind='call' AND state IN ('requested','running','waiting_input','unknown')";
export const pendingAttempts = "kind='att' AND state='pending'";
export const taskNotices = "kind='task' AND json_extract(value,'$.data.noticePending')=1";
export const pendingTyped = "state IN ('queued','running','sent')";
export const transcriptUserVoice =
  "json_extract(value,'$.role')='user' AND json_extract(value,'$.origin')='voice'";
export const transcriptInputId =
  "coalesce(json_extract(value,'$.inputId'),json_extract(value,'$.responseId'))";
export const transcriptProviderGen = "json_extract(value,'$.providerGen')";

export const runtimeSchemaVersion = migrations.at(-1)!.version;
export const oldestSchemaVersion = migrations[0]!.version;

export function initializeSchema(
  db: DatabasePort,
  beforeUpgrade?: (version: number) => void,
): void {
  initializeVersionedSchema(db, migrations, beforeUpgrade);
}

export function initializeVersionedSchema(
  db: DatabasePort,
  steps: readonly Migration[],
  beforeUpgrade?: (version: number) => void,
): void {
  const schemaVersion = steps.at(-1)!.version;
  const oldestVersion = steps[0]!.version;
  let applied: number | undefined;
  do {
    // Read the version under the same write lock that protects the migration.
    applied = db.transaction(() => {
      const { user_version: version } = db.query('PRAGMA user_version').get() as {
        user_version: number;
      };
      if (version === schemaVersion) return version;
      const empty = version === 0 && !db.query('SELECT 1 FROM sqlite_schema LIMIT 1').get();
      if (!empty && (version < oldestVersion || version > schemaVersion)) {
        throw new Error(
          `SQLite schema version ${version} is unsupported. Expected ${schemaVersion}. ` +
            'Keep the existing database and set state_path to a new file to start with empty state.',
        );
      }
      if (applied === undefined && version > 0) beforeUpgrade?.(version);
      const step = steps.find((candidate) => candidate.version > version)!;
      db.exec(step.sql);
      step.data?.(db);
      db.exec(`PRAGMA user_version = ${step.version}`);
      return step.version;
    });
  } while (applied < schemaVersion);
}
