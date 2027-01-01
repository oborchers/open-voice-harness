import type { SessionId } from './contracts';

export interface EventScope {
  folder: string;
  /** Changes anywhere in the folder: titles, the lists they appear in, settings and deletions. */
  conversations?: boolean;
  inbox?: boolean;
  /** Events of the folder itself, which no conversation owns. Only the feed returns them. */
  folderEvents?: boolean;
  own?: { owner: string; principal: string };
}

/** The session of the reader, and what else of the folder it follows. */
function sessionCondition(scope: EventScope | undefined) {
  const types = [
    ...(scope?.conversations
      ? [
          "'conversation.title'",
          "'conversations.changed'",
          "'config.changed'",
          "'artifact.deleted'",
        ]
      : []),
    ...(scope?.inbox ? ["'inbox.changed'"] : []),
  ];
  return types.length
    ? `(events.session_id=? OR json_extract(events.value,'$.type') IN (${types.join(',')}))`
    : 'events.session_id=?';
}

/** Events of conversations. With `mixed`, the events of folders that the reader follows as well. */
export function eventQuery(
  after: number,
  sessionId?: SessionId,
  scope?: EventScope,
  mixed = false,
) {
  const conditions = ['events.session_id IS NOT NULL'];
  const values: (string | number)[] = [after];
  if (sessionId) {
    conditions.push(sessionCondition(scope));
    values.push(sessionId);
  }
  if (scope) {
    conditions.push('EXISTS (SELECT 1 FROM sessions WHERE id=events.session_id AND folder=?)');
    values.push(scope.folder);
  }
  if (scope?.own) {
    conditions.push(`
      json_extract(events.value,'$.type')='record.changed' AND (
        (substr(json_extract(events.value,'$.data.id'),1,5)='task_' AND
         json_extract(events.value,'$.data.data.requester')=?) OR
        (substr(json_extract(events.value,'$.data.id'),1,4)='msg_' AND
         json_extract(events.value,'$.data.data.principal')=?)
      )
    `);
    values.push(scope.own.owner, scope.own.principal);
  }
  let where = conditions.join(' AND ');
  if (mixed && scope?.folderEvents) {
    where = `(${where}) OR events.folder=?`;
    values.push(scope.folder);
  } else if (mixed && !scope && !sessionId) where = '1';
  return { where: `events.seq>? AND (${where})`, values };
}
