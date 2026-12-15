import type { DatabasePort, Digest, MessageData, MessageId, SessionId } from './contracts';

type Prepared = { sequence: number; model_value: string; message_id?: MessageId | null };
type MessageSource = Partial<Pick<MessageData, 'principal' | 'sender' | 'type'>>;

const modelVisible = `AND coalesce(json_extract(value,'$.toolEvent.kind'), '')
  NOT IN ('tool_call','tool_result','agent_call')`;

export const voiceModelVisible = `${modelVisible} AND (
    json_extract(value,'$.role')<>'agent' OR json_extract(value,'$.messageId') IS NULL OR EXISTS (
      SELECT 1 FROM records AS message
      WHERE message.id=json_extract(transcript.value,'$.messageId')
        AND message.session_id=transcript.session_id AND message.kind='msg'
        AND json_extract(message.value,'$.data.principal') IS NOT 'runtime'
        AND (
          message.state IN ('heard','context_accepted','answered')
          OR (message.state='uncertain' AND json_extract(message.value,'$.data.priority')='silent'
            AND EXISTS (
              SELECT 1 FROM records AS attempt
              WHERE attempt.session_id=message.session_id AND attempt.kind='att'
                AND json_extract(attempt.value,'$.data.messageId')=message.id
                AND json_extract(attempt.value,'$.data.transportAccepted')=1
            ))
        )
    )
  )`;

export class ModelHistory {
  constructor(
    private readonly db: DatabasePort,
    private readonly digest: Digest,
  ) {}
  quoteMessage(id: SessionId, messageId: MessageId, quote: string, source?: MessageSource) {
    const { principal, sender, type: kind } = source ?? {};
    // Older message owners could be display names. Only authenticated namespaces prove a source.
    const sourceRef = /^(token:tok_|oauth:|operator:)/.test(principal ?? '')
      ? `source_${this.digest.hash(JSON.stringify([id, principal])).slice(0, 32)}`
      : undefined;
    return { messageId, kind, sender, sourceRef, quote };
  }
  historyMessage(id: SessionId, messageId: MessageId, quote: string) {
    const row = this.db
      .query(
        `SELECT json_extract(value,'$.data') AS value FROM records
        WHERE id=? AND session_id=? AND kind='msg'`,
      )
      .get(messageId, id) as { value: string } | null;
    const source = row ? (JSON.parse(row.value) as MessageSource) : undefined;
    if (source?.principal !== 'runtime') return this.quoteMessage(id, messageId, quote, source);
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
