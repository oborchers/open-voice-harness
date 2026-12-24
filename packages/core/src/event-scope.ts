import type { SessionId } from './contracts';

export interface EventScope {
  folder: string;
  /** Changes anywhere in the folder: titles, the lists they appear in, settings and deletions. */
  conversations?: boolean;
  inbox?: boolean;
  own?: { owner: string; principal: string };
}

export function eventQuery(after: number, sessionId?: SessionId, scope?: EventScope) {
  const conditions = ['events.seq>?'];
  const values: (string | number)[] = [after];
  if (sessionId) {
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
    conditions.push(
      types.length
        ? `(events.session_id=? OR json_extract(events.value,'$.type') IN (${types.join(',')}))`
        : 'events.session_id=?',
    );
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
  return { where: conditions.join(' AND '), values };
}
