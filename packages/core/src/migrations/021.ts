import type { DatabasePort } from '../contracts';

/**
 * Replaces the call, delivery and message generation counters with call IDs. A message belongs
 * to the call it was created in. Attempts name their call, and a resume names the last attempt
 * before it. Data that cannot be mapped onto a known call counts as stale and is never delivered.
 */
export const migration21 = {
  version: 21,
  sql: 'SELECT 1;', // Data only: the work happens in the function below.
  data: replaceGenerationCounters,
};

const stale = 'earlier-stale';
interface Voice {
  callGen?: number;
  deliveryGen?: number;
  callId?: string;
  previousCallId?: string;
  transcriptStart?: unknown;
  [key: string]: unknown;
}
interface Row {
  id: string;
  value: string;
}
type Json = { [key: string]: unknown };

function replaceGenerationCounters(db: DatabasePort): void {
  // A conversation can hold messages without ever having had a call, so it has no voice state.
  const sessions = db.query('SELECT id FROM sessions').all() as Array<{ id: string }>;
  for (const { id: session } of sessions) {
    const stored = db.query('SELECT value FROM voice_state WHERE session_id=?').get(session) as {
      value: string;
    } | null;
    const voice = (stored ? JSON.parse(stored.value) : {}) as Voice;
    const generation =
      voice.deliveryGen ?? Math.max(voice.callGen ?? 0, Number(!!voice.transcriptStart));
    const last = db
      .query(
        'SELECT call_id FROM conversation_calls WHERE session_id=? ORDER BY rowid DESC LIMIT 1',
      )
      .get(session) as { call_id: string } | null;
    const callId = last?.call_id ?? (generation > 0 ? 'earlier-current' : '');
    const previousCallId = generation > 1 ? 'earlier-previous' : '';
    const callGen = voice.callGen ?? 0;
    delete voice.callGen;
    delete voice.deliveryGen;
    if (stored)
      db.query('UPDATE voice_state SET value=? WHERE session_id=?').run(
        JSON.stringify({ ...voice, callId, previousCallId }),
        session,
      );
    const ids = { callId, previousCallId, generation, callGen };
    const records = db
      .query(
        "SELECT id, value FROM records WHERE session_id=? AND kind IN ('att','msg','req') ORDER BY kind='att' DESC, rowid",
      )
      .all(session) as Row[];
    const put = db.query('UPDATE records SET value=? WHERE id=?');
    // Attempts come first: the last one before a resume becomes its message's watermark.
    const resumed = new Map<string, string>();
    for (const row of records) {
      const record = JSON.parse(row.value) as { data?: Json };
      const data = record.data;
      if (!data) continue;
      if (row.id.startsWith('att_')) attemptCall(row.id, data, ids, resumed);
      else if (row.id.startsWith('msg_')) messageCalls(row.id, data, ids, resumed);
      else requestCall(data, ids);
      put.run(JSON.stringify(record), row.id);
    }
  }
}

interface Ids {
  callId: string;
  previousCallId: string;
  generation: number;
  callGen: number;
}

function messageCalls(id: string, data: Json, ids: Ids, resumed: Map<string, string>): void {
  const after = resumed.get(id);
  if (after) data['resumedAfter'] = after;
  const created = data['deliveryCallGen'];
  const next = data['nextCallGen'];
  delete data['deliveryCallGen'];
  delete data['nextCallGen'];
  let callId = created === ids.generation || ids.generation <= 1 ? ids.callId : stale;
  if (typeof next === 'number') {
    // Received between calls: it waits for the call that follows the one it was created in.
    data['betweenCalls'] = true;
    if (next === ids.generation) callId = ids.previousCallId || stale;
    else if (next === ids.generation + 1) callId = ids.callId || stale;
    else callId = stale;
  }
  if (callId) data['callId'] = callId;
}

function requestCall(data: Json, ids: Ids): void {
  const created = data['deliveryCallGen'];
  delete data['deliveryCallGen'];
  const callId = created === ids.generation ? ids.callId : stale;
  if (callId) data['callId'] = callId;
}

function attemptCall(id: string, data: Json, ids: Ids, resumed: Map<string, string>): void {
  data['callId'] = data['callGen'] === ids.callGen ? ids.callId : stale;
  delete data['callGen'];
  delete data['clientGen'];
  if (data['beforeResume'] === true && typeof data['messageId'] === 'string')
    resumed.set(data['messageId'], id);
  delete data['beforeResume'];
}
