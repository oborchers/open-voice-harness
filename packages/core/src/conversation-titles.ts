import { joinsVoiceContribution, voiceBlocks } from './contracts';
import type { DatabasePort, SessionId, TranscriptEntry } from './contracts';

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
    return this.voiceQuestion(id, answer);
  }

  private voiceQuestion(id: SessionId, answer: TranscriptEntry): string {
    const entries: TranscriptEntry[] = [];
    let newest: TranscriptEntry | undefined;
    let latest: TranscriptEntry | undefined;
    let adjacent = true;
    for (const entry of this.before(id, answer.sequence)) {
      if (entry.role === 'agent' || entry.toolEvent) continue;
      if (entry.origin !== 'voice' || entry.providerGen !== answer.providerGen) break;
      if (entry.role === 'user') {
        if (latest && !joinsVoiceContribution(entry, latest, adjacent)) break;
        newest ??= entry;
        latest = entry;
      }
      adjacent = entry.role === 'user';
      entries.push(entry);
    }
    if (!newest) return '';
    // Match the history's ordering when the provider supplies timing or contribution IDs.
    const fragments = voiceBlocks(entries.reverse()).get(newest.sequence);
    return fragments?.map(({ text }) => text).join('') ?? '';
  }

  private *before(id: SessionId, cursor: number): Iterable<TranscriptEntry> {
    const page = this.db.query(`SELECT sequence,value FROM transcript WHERE session_id=?
      AND sequence<? ORDER BY sequence DESC LIMIT 32`);
    for (;;) {
      const rows = page.all(id, cursor) as Row[];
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
