import type { DatabasePort, Digest, MessageData, MessageId, SessionId } from './contracts';

type Prepared = { sequence: number; model_value: string; message_id?: MessageId | null };
type MessageSource = Partial<
  Pick<MessageData, 'principal' | 'sender' | 'sourceRef' | 'taskId' | 'type'>
>;

const modelVisible = `AND coalesce(json_extract(value,'$.toolEvent.kind'), '')
  NOT IN ('tool_call','tool_result','agent_call','agent_result','task_reply')
  AND NOT EXISTS (
    SELECT 1 FROM records AS message
    WHERE message.id=json_extract(transcript.value,'$.messageId')
    AND (
      message.state IN ('expired','withdrawn','superseded')
      OR (json_extract(message.value,'$.data.type')='notify' AND EXISTS (
        SELECT 1 FROM records AS task
        WHERE task.id=json_extract(message.value,'$.data.taskId')
          AND task.session_id=message.session_id AND task.kind='task'
          AND task.state IN ('completed','failed','cancelled')
      ))
    )
  )`;

export const voiceModelVisible = `${modelVisible} AND NOT EXISTS (
  SELECT 1 FROM records AS message
  WHERE message.id=json_extract(transcript.value,'$.messageId')
    AND json_extract(message.value,'$.data.only_if_active')=1
    AND message.state NOT IN ('heard','context_accepted','answered')
)`;

const restoredQuote = `AND (
  message.state IN ('heard','context_accepted','answered')
  OR (message.state IN ('queued','uncertain')
    AND json_extract(message.value,'$.data.type')='notify'
    AND json_extract(message.value,'$.data.only_if_active') IS NOT 1
    AND EXISTS (
      SELECT 1 FROM records AS attempt
      WHERE attempt.session_id=message.session_id AND attempt.kind='att'
        AND json_extract(attempt.value,'$.data.messageId')=message.id
        AND (json_extract(attempt.value,'$.data.accepted')=1 OR (
          json_extract(message.value,'$.data.priority')='silent'
          AND json_extract(attempt.value,'$.data.transportAccepted')=1
        ))
    ))
)`;

export class ModelHistory {
  constructor(
    private readonly db: DatabasePort,
    private readonly digest: Digest,
  ) {}
  sourceReference(id: SessionId, principal: string): string | undefined {
    if (/^(token:tok_|oauth:|operator:)/.test(principal))
      return `source_${this.digest.hash(JSON.stringify([id, principal])).slice(0, 32)}`;
  }
  quoteMessage(messageId: MessageId, quote: string, source?: MessageSource) {
    // Older message owners could be user-supplied names, even in today's identity namespaces.
    const { sender, sourceRef, taskId, type: kind } = source ?? {};
    return { messageId, kind, sender, sourceRef, taskId, quote };
  }
  historyMessage(id: SessionId, messageId: MessageId, quote: string, selection?: 'restored') {
    const visible = selection === 'restored' ? restoredQuote : '';
    const row = this.db
      .query(
        `SELECT json_extract(value,'$.data') AS value FROM records AS message
        WHERE id=? AND session_id=? AND kind='msg' ${visible}`,
      )
      .get(messageId, id) as { value: string } | null;
    if (!row && selection === 'restored') return;
    const source = row ? (JSON.parse(row.value) as MessageSource) : undefined;
    if (source?.principal !== 'runtime') return this.quoteMessage(messageId, quote, source);
  }
  hasUnconfirmedCallQuote(id: SessionId, providerGen: number): boolean {
    return Boolean(
      this.db
        .query(
          `SELECT 1 FROM records AS attempt JOIN records AS message
        ON message.id=json_extract(attempt.value,'$.data.messageId')
        WHERE attempt.session_id=? AND attempt.kind='att' AND message.kind='msg'
          AND json_extract(attempt.value,'$.data.providerGen')=?
          AND json_extract(message.value,'$.data.only_if_active')=1
          AND message.state NOT IN ('heard','context_accepted','answered') LIMIT 1`,
        )
        .get(id, providerGen),
    );
  }
  *before(id: SessionId, after: number, before: number): Iterable<string> {
    const history = this.db.query(`SELECT sequence,model_value,
      CASE WHEN json_extract(value,'$.role')='agent' THEN json_extract(value,'$.messageId') END AS message_id
      FROM transcript WHERE session_id=? AND sequence>? AND sequence<? ${modelVisible}
      ORDER BY sequence LIMIT 128`);
    yield* this.modelPages(
      (cursor) => history.all(id, cursor, before) as Prepared[],
      after,
      (row) => {
        if (!row.message_id) return row.model_value;
        const { text } = JSON.parse(row.model_value) as { text: string };
        const external = this.historyMessage(id, row.message_id, text);
        return external ? JSON.stringify({ role: 'agent', external }) : row.model_value;
      },
    );
  }
  *lateReplies(id: SessionId, before: number): Iterable<string> {
    const lateReplies = this.db.query(`SELECT reply.sequence,reply.model_value
      FROM transcript AS reply INDEXED BY transcript_typed_replies
      WHERE reply.session_id=? AND reply.sequence>? AND json_extract(reply.value,'$.role')='assistant'
        AND json_type(reply.value,'$.typedMessageId') IS NOT NULL
        AND EXISTS (SELECT 1 FROM transcript AS prompt INDEXED BY transcript_typed
          WHERE prompt.session_id=reply.session_id AND json_extract(prompt.value,'$.role')='user'
            AND json_extract(prompt.value,'$.typedMessageId')=json_extract(reply.value,'$.typedMessageId')
            AND prompt.sequence<?)
      ORDER BY reply.sequence LIMIT 128`);
    yield* this.modelPages((cursor) => lateReplies.all(id, cursor, before) as Prepared[], before);
  }
  private *modelPages(
    read: (cursor: number) => Prepared[],
    cursor: number,
    render: (row: Prepared) => string = (row) => row.model_value,
  ): Iterable<string> {
    for (;;) {
      const rows = read(cursor);
      if (!rows.length) return;
      yield rows.map(render).join(',');
      cursor = rows.at(-1)!.sequence;
    }
  }
}
