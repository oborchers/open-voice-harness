/** Whether the sender credential of a stored message is still valid. */
export function activeSender(principal: string, now: string): string {
  return `(${principal}='local'
    OR EXISTS (SELECT 1 FROM issued_tokens WHERE 'token:' || id=${principal})
    OR EXISTS (SELECT 1 FROM configured_token WHERE 'token:' || id=${principal} AND enabled=1 AND revoked=0)
    OR EXISTS (SELECT 1 FROM oauth_clients WHERE 'oauth:' || id=${principal}
      AND confirmed=1 AND expires>unixepoch(${now})))`;
}

/** Read authority for a stored notice. */
export function noticeReadAccess(principal: string, session: string, now: string): string {
  const active = activeSender(principal, now);
  const task = `EXISTS (SELECT 1 FROM records task
    WHERE task.id=json_extract(r.value,'$.data.taskId') AND task.kind='task' AND task.session_id=${session}
    AND (json_extract(task.value,'$.data.mailbox.takenBy')=${principal}
      OR CASE WHEN json_type(task.value,'$.data.requester')='text'
      THEN ${principal}=CASE WHEN json_extract(task.value,'$.data.requester') LIKE 'oauth:%'
        THEN json_extract(task.value,'$.data.requester')
        ELSE 'token:' || json_extract(task.value,'$.data.requester') END
      ELSE json_extract(task.value,'$.data.principal')=${principal}
        OR EXISTS (SELECT 1 FROM issued_tokens t WHERE 'token:' || t.id=${principal}
          AND t.sender=json_extract(task.value,'$.data.principal')
          AND (SELECT count(*) FROM issued_tokens WHERE sender=t.sender)=1) END))`;
  return `(${active} AND (json_extract(r.value,'$.data.taskId') IS NULL OR ${task}))`;
}
