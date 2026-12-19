import type { Attempt, DatabasePort, Message, SessionId, TaskId } from '../contracts';
import type { Kernel } from '../kernel';
import {
  pendingAttempts,
  openMessages,
  deliverableMessages,
  noticeReplacementCandidates,
} from '../sqlite-schema';

/** Message-owned queries preserve their indexes, bindings and stored order. */
export class MessageQueries {
  constructor(
    private readonly db: DatabasePort,
    private readonly records: Pick<Kernel, 'matchRecords'>,
  ) {}
  pendingDelivery(id: SessionId): Attempt[] {
    return this.records.matchRecords<Attempt>(id, pendingAttempts, [], 'records_pending_attempts');
  }
  deliveryAttempts(id: SessionId, messageId: string): Attempt[] {
    return this.records.matchRecords<Attempt>(
      id,
      "kind='att' AND json_extract(value,'$.data.messageId')=?",
      [messageId],
      'records_message_attempts',
    );
  }
  messages(id: SessionId, selection: 'all' | 'open' | 'queued' = 'all'): Message[] {
    if (selection === 'open')
      return this.records.matchRecords(id, openMessages, [], 'records_open_messages');
    if (selection === 'queued')
      return this.records.matchRecords(id, deliverableMessages, [], 'records_queued_messages');
    return this.records.matchRecords(id, "kind='msg'");
  }
  keyedNotices(id: SessionId, key: string, principal: string, taskId?: TaskId): Message[] {
    return this.records.matchRecords(id, noticeReplacementCandidates, [
      key,
      principal,
      taskId ?? null,
    ]);
  }
  hasAnnouncement(id: SessionId, origin: string, text: string): boolean {
    return !!this.db
      .query(
        `SELECT 1 FROM records INDEXED BY records_message_origin WHERE session_id=? AND kind='msg'
      AND json_extract(value,'$.data.originId')=? AND json_extract(value,'$.data.text')=? LIMIT 1`,
      )
      .get(id, origin, text);
  }
}
