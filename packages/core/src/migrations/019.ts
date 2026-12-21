/**
 * Maps delivery to three stages. A message is queued or accepted by the model; an attempt is
 * pending (handed off), accepted or interrupted. An attempt that ended without a confirmed
 * interruption keeps the spoken mark. Playback evidence and transport marks are dropped.
 */
export const migration19 = {
  version: 19,
  sql: `
    UPDATE records SET value=json_set(value,'$.state','accepted')
      WHERE kind='msg' AND state IN ('heard','context_accepted');
    UPDATE records SET value=json_remove(json_set(value,'$.state','accepted'),'$.data.callEnded')
      WHERE kind='msg' AND state='uncertain' AND EXISTS (
        SELECT 1 FROM records AS attempt
        WHERE attempt.session_id=records.session_id AND attempt.kind='att'
          AND json_extract(attempt.value,'$.data.messageId')=records.id
          AND (json_extract(attempt.value,'$.data.accepted')=1
            OR json_extract(attempt.value,'$.data.transportAccepted')=1));
    UPDATE records SET value=json_set(value,'$.state','queued')
      WHERE kind='msg' AND state='uncertain';
    UPDATE records SET value=json_set(value,'$.data.accepted',json('true'))
      WHERE kind='att' AND (json_extract(value,'$.data.transportAccepted')=1
        OR state IN ('heard','context_accepted'));
    UPDATE records SET value=json_set(value,'$.data.spoken',json('true'))
      WHERE kind='att' AND state='uncertain' AND json_extract(value,'$.data.interruptionReason') IS NULL;
    UPDATE records SET value=json_set(value,'$.state',CASE
        WHEN state IN ('heard','context_accepted') THEN 'accepted'
        WHEN json_extract(value,'$.data.interruptionReason') IS NOT NULL THEN 'interrupted'
        WHEN json_extract(value,'$.data.accepted')=1 THEN 'accepted'
        ELSE 'interrupted' END)
      WHERE kind='att' AND state IN ('heard','context_accepted','uncertain');
    UPDATE records SET value=json_remove(value,'$.data.evidence','$.data.progress','$.data.transportAccepted')
      WHERE kind='att';
    DROP INDEX records_queued_messages;
    DROP INDEX records_open_messages;
    CREATE INDEX records_queued_messages ON records(session_id) WHERE kind='msg' AND state='queued';
    CREATE INDEX records_open_messages ON records(session_id,json_extract(value,'$.data.principal')) WHERE kind='msg' AND state NOT IN ('answered','expired','withdrawn','superseded') AND (json_extract(value,'$.data.type')='ask' OR state<>'accepted');
  `,
};
