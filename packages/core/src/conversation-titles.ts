import { joinsVoiceContribution, voiceContributionId } from './contracts';
import type { DatabasePort, SessionId, TranscriptEntry } from './contracts';
import { transcriptProviderGen } from './sqlite-schema';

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
    const fragments: string[] = [];
    let latest: TranscriptEntry | undefined;
    for (const entry of this.voiceBefore(id, answer)) {
      if (entry.role === 'assistant') {
        // An identified input may overlap model output. Unidentified input stops at the last answer.
        if (latest && voiceContributionId(latest) === undefined) break;
        continue;
      }
      if (latest && !joinsVoiceContribution(entry, latest, latest.sequence - entry.sequence === 1))
        break;
      fragments.push(entry.text);
      latest = entry;
    }
    return fragments.reverse().join('');
  }

  private *voiceBefore(id: SessionId, answer: TranscriptEntry): Iterable<TranscriptEntry> {
    const page = this.db.query(`SELECT sequence,value FROM transcript WHERE session_id=?
      AND sequence<? AND json_extract(value,'$.origin')='voice'
      AND json_extract(value,'$.role') IN ('user','assistant') AND ${transcriptProviderGen} IS ?
      ORDER BY sequence DESC LIMIT 32`);
    let cursor = answer.sequence;
    for (;;) {
      const rows = page.all(id, cursor, answer.providerGen ?? null) as Row[];
      if (!rows.length) return;
      for (const { sequence, value } of rows)
        yield { ...(JSON.parse(value) as TranscriptEntry), sequence };
      cursor = rows.at(-1)!.sequence;
    }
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
