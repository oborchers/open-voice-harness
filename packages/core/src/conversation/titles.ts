import { voiceBlocks, voiceBlockText } from '../contracts';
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
  /** The user's words behind a typed answer, and where they stand in the transcript. */
  question(id: SessionId, answer: TranscriptEntry): { text: string; sequence: number } | undefined {
    const row = this.db
      .query(
        `SELECT sequence,json_extract(value,'$.text') AS text
        FROM transcript WHERE session_id=? AND json_extract(value,'$.role')='user'
        AND json_extract(value,'$.typedMessageId')=? LIMIT 1`,
      )
      .get(id, answer.typedMessageId!) as { text: string; sequence: number } | null;
    return row ?? undefined;
  }

  /** A bounded sample of the call after this entry. A call without user words has none. */
  callSample(id: SessionId, after: number): { text: string; end: number } | undefined {
    const rows = this.db
      .query(
        'SELECT sequence,value FROM transcript WHERE session_id=? AND sequence>? ORDER BY sequence',
      )
      .all(id, after) as Row[];
    const entries = rows
      .map(({ sequence, value }) => ({ ...(JSON.parse(value) as TranscriptEntry), sequence }))
      .filter(isContribution);
    if (!entries.some(({ role }) => role === 'user')) return;
    return { text: spread(turns(entries)), end: rows.at(-1)!.sequence };
  }

  /** The conversation exists and its user has not named it. */
  open(id: SessionId): boolean {
    return Boolean(
      this.db
        .query("SELECT 1 FROM conversations WHERE session_id=? AND title_state IS NOT 'manual'")
        .get(id),
    );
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
  /** The end of a call replaces any title that the user did not choose. */
  saveCall(id: SessionId, title: string): boolean {
    const row = this.db
      .query(
        `UPDATE conversations SET title=?,title_state='model'
      WHERE session_id=? AND title_state IS NOT 'manual' RETURNING session_id`,
      )
      .get(title, id);
    return Boolean(row);
  }
}

// The largest sample matches the largest exchange, so small context windows still fit.
const sampleLength = 1800;
const sliceCount = 6;
const answerLength = 120;

function isContribution(entry: TranscriptEntry): boolean {
  return entry.role !== 'agent' && !entry.toolEvent && !entry.toolDelivery && !!entry.text;
}

/** Each spoken block and each typed entry is one line, in the order it began. */
function turns(entries: TranscriptEntry[]): string {
  const blocks = voiceBlocks(entries);
  const seen = new Set<TranscriptEntry[]>();
  const lines: string[] = [];
  for (const entry of entries) {
    const block = blocks.get(entry.sequence) ?? [entry];
    if (seen.has(block)) continue;
    seen.add(block);
    const text = voiceBlockText(block);
    const said =
      entry.role === 'assistant' ? Array.from(text).slice(0, answerLength).join('') : text;
    lines.push(`${entry.role}: ${said.trim()}`);
  }
  return lines.join('\n');
}

/** Short calls are sent whole. Longer ones as slices spaced evenly from start to end. */
function spread(text: string): string {
  const characters = Array.from(text);
  if (characters.length <= sampleLength) return text;
  const length = sampleLength / sliceCount;
  const step = (characters.length - length) / (sliceCount - 1);
  return Array.from({ length: sliceCount }, (_, index) => {
    const start = Math.round(index * step);
    return characters.slice(start, start + length).join('');
  }).join('\n…\n');
}
