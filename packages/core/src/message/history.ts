import type {
  Clock,
  DatabasePort,
  Digest,
  Message,
  MessageData,
  MessageId,
  NoticeValidity,
  SessionId,
} from '../contracts';
import type { TranscriptAttachment } from '../contracts';
import { noticeValidity } from './validity';
import { storedExternalEnvelope } from '../envelope';
import type { TranscriptEntry } from '../contracts';

type Prepared = {
  sequence: number;
  model_value: string;
  message_id?: MessageId | null;
  reply?: string | null;
};

/** The revision of one inbox item that a model received. Messages have revision zero. */
type Quoted = { id: string; revision: number };

/** The quote keeps the call it answers, so parallel replies of one server stay apart. */
function taskReply(sequence: number, value: string, onQuote?: (quoted: Quoted) => void): string {
  const { text, attachments, time, toolEvent } = JSON.parse(value) as TranscriptEntry;
  const { source, tool, callId, state } = toolEvent!;
  if (callId && state !== 'input_required') onQuote?.({ id: callId, revision: sequence });
  return JSON.stringify({
    role: 'agent',
    attachments,
    external: { kind: 'task_reply', sender: source, tool, callId, state, time, quote: text },
  });
}

const toolKinds = "'tool_call','tool_result','agent_call','agent_result'";
/** Tool rows stay out, except the one line that a deleted text leaves. */
const visibleWithout = (
  kinds: string,
) => `AND (json_extract(value,'$.toolEvent.artifactDeleted') IS 1
    OR coalesce(json_extract(value,'$.toolEvent.kind'), '') NOT IN (${kinds}))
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

/** A voice model gets a task reply through delivery and recall, not as restored history. */
const modelVisible = visibleWithout(`${toolKinds},'task_reply'`);
/** The text model has no delivery, so task replies stay in its history as quotes. */
const textModelVisible = visibleWithout(toolKinds);

const voiceModelVisible = `${modelVisible} AND NOT EXISTS (
  SELECT 1 FROM records AS message
  WHERE message.id=json_extract(transcript.value,'$.messageId')
    AND json_extract(message.value,'$.data.only_if_active')=1
    AND message.state NOT IN ('accepted','answered')
)`;

const restoredQuote = `AND (
  message.state IN ('accepted','answered')
  OR (message.state='queued'
    AND json_extract(message.value,'$.data.type')='notify'
    AND json_extract(message.value,'$.data.only_if_active') IS NOT 1
    AND EXISTS (
      SELECT 1 FROM records AS attempt
      WHERE attempt.session_id=message.session_id AND attempt.kind='att'
        AND json_extract(attempt.value,'$.data.messageId')=message.id
        AND json_extract(attempt.value,'$.data.accepted')=1
    ))
)`;

export class ModelHistory {
  constructor(
    private readonly db: DatabasePort,
    private readonly digest: Digest,
    private readonly clock: Clock,
  ) {}
  voiceHistory(id: SessionId): TranscriptEntry[] {
    const rows = this.db
      .query(
        `SELECT sequence,value FROM transcript WHERE session_id=? AND sequence>? ${voiceModelVisible}
          ORDER BY sequence LIMIT ?`,
      )
      .all(id, 0, Number.MAX_SAFE_INTEGER) as { sequence: number; value: string }[];
    return rows.map((row) => ({
      ...(JSON.parse(row.value) as TranscriptEntry),
      sequence: row.sequence,
    }));
  }
  sourceReference(id: SessionId, principal: string): string | undefined {
    if (/^(token:tok_|oauth:|operator:)/.test(principal))
      return `source_${this.digest.hash(JSON.stringify([id, principal])).slice(0, 32)}`;
  }
  quoteMessage(
    messageId: MessageId,
    quote: string,
    source?: MessageData,
    validity?: NoticeValidity,
  ) {
    // Older message owners could be user-supplied names, even in today's identity namespaces.
    const {
      sender,
      sourceRef,
      taskId,
      type: kind,
      createdAt,
      expiresAt,
      noticeInvalidation,
      files,
      topic,
      context,
    } = source ?? {};
    return {
      messageId,
      kind,
      sender,
      sourceRef,
      taskId,
      createdAt,
      expiresAt,
      noticeInvalidation,
      validity,
      topic,
      context,
      quote,
      files,
      ...(source?.originId?.startsWith('txt_') && {
        callerInput: this.callerInput(messageId, source.originId),
      }),
    };
  }
  private callerInput(messageId: MessageId, typedMessageId: string) {
    const row = this.db
      .query(
        `SELECT value FROM transcript
      WHERE session_id=(SELECT session_id FROM records WHERE id=?)
        AND json_extract(value,'$.typedMessageId')=?
        AND json_extract(value,'$.role')='user' LIMIT 1`,
      )
      .get(messageId, typedMessageId) as { value: string } | null;
    if (!row) return;
    const input = JSON.parse(row.value) as TranscriptEntry;
    return {
      external: storedExternalEnvelope({
        id: typedMessageId,
        source: 'user:typed',
        kind: 'typed',
        time: input.time,
        text: JSON.stringify({
          text: input.text,
          attachments: (input.attachments ?? []).map(({ kind, name, mediaType }) => ({
            kind,
            name,
            mediaType,
          })),
        }),
      }),
    };
  }
  historyMessage(id: SessionId, messageId: MessageId, quote: string, selection?: 'restored') {
    const external = this.messageQuote(id, messageId, quote, selection);
    if ((external?.validity ?? 'current') === 'current') return external;
  }
  private messageQuote(
    id: SessionId,
    messageId: MessageId,
    quote: string,
    selection?: 'restored',
    asOf = Date.parse(this.clock.now()),
  ) {
    const visible = selection === 'restored' ? restoredQuote : '';
    const row = this.db
      .query(
        `SELECT state,json_extract(value,'$.data') AS value FROM records AS message
        WHERE id=? AND session_id=? AND kind='msg' ${visible}`,
      )
      .get(messageId, id) as { state: Message['state']; value: string } | null;
    if (!row && selection === 'restored') return;
    const source = row ? (JSON.parse(row.value) as MessageData) : undefined;
    if (source?.principal === 'runtime') return;
    const validity = row && source ? noticeValidity(row, source, asOf) : undefined;
    return this.quoteMessage(messageId, quote, source, validity);
  }
  nextNoticeExpiry(id: SessionId, asOf: number): number {
    const { expiry } = this.db
      .query(
        `SELECT min(json_extract(value,'$.data.expiresAt')) AS expiry
      FROM records WHERE session_id=? AND kind='msg'
      AND json_extract(value,'$.data.type')='notify'
      AND json_extract(value,'$.data.expiresAt')>?`,
      )
      .get(id, new Date(asOf).toISOString()) as { expiry: string | null };
    return expiry ? Date.parse(expiry) : Infinity;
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
          AND message.state NOT IN ('accepted','answered') LIMIT 1`,
        )
        .get(id, providerGen),
    );
  }
  *before(
    id: SessionId,
    after: number,
    before: number,
    asOf: number,
    onQuote?: (quoted: Quoted) => void,
  ): Iterable<string> {
    const history = this.db.query(`SELECT sequence,model_value,
      CASE WHEN json_extract(value,'$.role')='agent' THEN json_extract(value,'$.messageId') END AS message_id,
      CASE WHEN json_extract(value,'$.toolEvent.kind')='task_reply' THEN value END AS reply
      FROM transcript WHERE session_id=? AND sequence>? AND sequence<? ${textModelVisible}
      ORDER BY sequence LIMIT 128`);
    yield* this.modelPages(
      (cursor) => history.all(id, cursor, before) as Prepared[],
      after,
      (row) => {
        if (row.reply) return taskReply(row.sequence, row.reply, onQuote);
        if (!row.message_id) return row.model_value;
        const { text } = JSON.parse(row.model_value) as { text: string };
        const external = this.messageQuote(id, row.message_id, text, undefined, asOf);
        if ((external?.validity ?? 'current') !== 'current') return '';
        if (external?.kind === 'notify' || external?.kind === 'ask')
          onQuote?.({ id: row.message_id, revision: 0 });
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
      yield rows.map(render).filter(Boolean).join(',');
      cursor = rows.at(-1)!.sequence;
    }
  }

  /** Attachments from the current call, or since the last answer outside a call, oldest first. */
  recentAttachments(id: SessionId, limit: number, callStart?: number): TranscriptAttachment[] {
    const rows = this.db
      .query(
        `SELECT json_extract(value,'$.attachments') AS attachments FROM transcript
        WHERE session_id=? AND json_extract(value,'$.role')='user'
          AND json_extract(value,'$.attachments') IS NOT NULL AND sequence>
          COALESCE(?,(SELECT MAX(sequence) FROM transcript WHERE session_id=?
            AND json_extract(value,'$.role')='assistant'),0)
        ORDER BY sequence`,
      )
      .all(id, callStart ?? null, id) as { attachments: string }[];
    const all = rows.flatMap(
      ({ attachments }) => JSON.parse(attachments) as TranscriptAttachment[],
    );
    return all.slice(-limit);
  }
}
