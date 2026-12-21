import { joinsVoiceContribution, voiceBlocks, voiceContributionId } from '../contracts';
import type { DatabasePort, SessionId, TranscriptEntry } from '../contracts';

type Row = { sequence: number; value: string };

/**
 * A claimed title stays claimed when the outcome of inference is unknown. Only a confirmed
 * answer that names no topic releases the claim, so the next exchange can try again.
 */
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
    const earlier = this.voiceBefore(id, answer);
    for (const entry of earlier) {
      if (entry.role !== 'user') continue;
      return isUnidentifiedTimedInput(entry)
        ? timedQuestion(entry, earlier)
        : consecutiveQuestion(entry, earlier);
    }
    return '';
  }

  private *voiceBefore(id: SessionId, answer: TranscriptEntry): IterableIterator<TranscriptEntry> {
    for (const entry of this.before(id, answer.sequence)) {
      if (entry.role === 'agent' || entry.toolEvent) continue;
      if (entry.origin !== 'voice' || entry.providerGen !== answer.providerGen) return;
      yield entry;
    }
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
  release(id: SessionId): boolean {
    return Boolean(
      this.db
        .query(
          `UPDATE conversations SET title_state=NULL
      WHERE session_id=? AND title_state='attempted' RETURNING session_id`,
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

type TimedInput = TranscriptEntry & {
  providerTiming: NonNullable<TranscriptEntry['providerTiming']>;
};

function isUnidentifiedTimedInput(entry: TranscriptEntry): entry is TimedInput {
  return (
    entry.role === 'user' && !!entry.providerTiming && voiceContributionId(entry) === undefined
  );
}

function timedQuestion(newest: TimedInput, earlier: Iterable<TranscriptEntry>): string {
  const entries = [newest];
  let last = newest;
  for (const entry of earlier) {
    if (!isUnidentifiedTimedInput(entry)) continue;
    // The provider may transcribe audio out of order. Receipt order cannot mark this boundary.
    entries.push(entry);
    if (entry.providerTiming.startMs > last.providerTiming.startMs) last = entry;
  }
  return questionText(entries, last);
}

function consecutiveQuestion(newest: TranscriptEntry, earlier: Iterable<TranscriptEntry>): string {
  const entries = [newest];
  let latest = newest;
  let adjacent = true;
  for (const entry of earlier) {
    if (entry.role === 'user') {
      if (!joinsVoiceContribution(entry, latest, adjacent)) break;
      latest = entry;
    }
    adjacent = entry.role === 'user';
    entries.push(entry);
  }
  return questionText(entries, newest);
}

function questionText(entries: TranscriptEntry[], anchor: TranscriptEntry): string {
  const fragments = voiceBlocks(entries.reverse()).get(anchor.sequence)!;
  return fragments.map(({ text }) => text).join('');
}
