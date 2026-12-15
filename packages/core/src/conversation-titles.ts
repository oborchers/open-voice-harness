import { joinsVoiceContribution } from './contracts';
import type { DatabasePort, SessionId, TranscriptEntry } from './contracts';
import { transcriptProviderGen, transcriptUserVoice } from './sqlite-schema';

type Row = { sequence: number; value: string };

/** A claimed title stays claimed even when the outcome of inference is unknown. */
export class ConversationTitles {
  constructor(private readonly db: DatabasePort) {}
  available(id: SessionId): boolean {
    return Boolean(
      this.db
        .query('SELECT 1 FROM conversations WHERE session_id=? AND title_state IS NULL')
        .get(id),
    );
  }
  pending(id: SessionId): boolean {
    return Boolean(
      this.db
        .query("SELECT 1 FROM conversations WHERE session_id=? AND title_state='attempted'")
        .get(id),
    );
  }
  question(id: SessionId, answer: TranscriptEntry): string {
    if (answer.typedMessageId) {
      const row = this.db
        .query(
          `SELECT json_extract(value,'$.text') AS text
        FROM transcript WHERE session_id=? AND json_extract(value,'$.role')='user'
        AND json_extract(value,'$.typedMessageId')=? LIMIT 1`,
        )
        .get(id, answer.typedMessageId) as { text: string } | null;
      return row?.text ?? '';
    }
    const rows = this.db
      .query(
        `SELECT sequence,value FROM transcript WHERE session_id=?
      AND sequence<? AND ${transcriptUserVoice} AND ${transcriptProviderGen} IS ?
      ORDER BY sequence DESC LIMIT 32`,
      )
      .all(id, answer.sequence, answer.providerGen ?? null) as Row[];
    let latest: TranscriptEntry | undefined;
    let question = '';
    for (const row of rows) {
      const entry = { ...(JSON.parse(row.value) as TranscriptEntry), sequence: row.sequence };
      if (latest && !joinsVoiceContribution(entry, latest, latest.sequence - entry.sequence === 1))
        break;
      question = entry.text + question;
      latest = entry;
    }
    return question;
  }
  claim(id: SessionId): boolean {
    return Boolean(
      this.db
        .query(
          `UPDATE conversations SET title_state='attempted'
      WHERE session_id=? AND title_state IS NULL RETURNING session_id`,
        )
        .get(id),
    );
  }
  save(id: SessionId, title: string): boolean {
    const row = this.db
      .query(
        `UPDATE conversations SET title=?,title_state='model'
      WHERE session_id=? AND title_state='attempted' RETURNING session_id`,
      )
      .get(title, id);
    return Boolean(row);
  }
}
