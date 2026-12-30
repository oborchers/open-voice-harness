import { voiceBlocks, voiceBlockText } from '../contracts';
import type { CallerWord, DatabasePort, SessionId, TranscriptEntry } from '../contracts';

const maxContributions = 10;
const maxCharacters = 4000;

/**
 * What the user of this conversation last said or typed, oldest first. A contribution is one
 * block of the transcript, joined by the same rule as the shown conversation.
 */
export function callerWords(db: DatabasePort, id: SessionId): CallerWord[] {
  // One contribution more than needed, so none of those returned is cut at the page start.
  for (let limit = 500; ; limit *= 4) {
    const entries = spokenAndTyped(db, id, limit);
    const said = contributions(entries);
    if (said.length > maxContributions || entries.length < limit) return newest(said);
  }
}

/** The newest user and model entries, oldest first. The model entries separate the turns. */
function spokenAndTyped(db: DatabasePort, id: SessionId, limit: number): TranscriptEntry[] {
  const rows = db
    .query(
      `SELECT sequence,value FROM transcript WHERE session_id=?
        AND json_extract(value,'$.role') IN ('user','assistant') ORDER BY sequence DESC LIMIT ?`,
    )
    .all(id, limit) as { sequence: number; value: string }[];
  return rows
    .reverse()
    .map(({ sequence, value }) => ({ ...(JSON.parse(value) as TranscriptEntry), sequence }));
}

function contributions(entries: readonly TranscriptEntry[]): CallerWord[] {
  const blocks = voiceBlocks(entries);
  const seen = new Set<readonly TranscriptEntry[]>();
  const said: CallerWord[] = [];
  for (const entry of entries) {
    if (entry.role !== 'user' || entry.origin === 'agent') continue;
    const block = blocks.get(entry.sequence) ?? [entry];
    if (seen.has(block)) continue;
    seen.add(block);
    const text = voiceBlockText(block).trim();
    if (text) said.push({ time: entry.time, source: entry.origin, text });
  }
  return said;
}

/** The newest contributions take the room first. The oldest one that fits partly keeps its end. */
function newest(said: CallerWord[]): CallerWord[] {
  const kept: CallerWord[] = [];
  let room = maxCharacters;
  for (const word of said.slice(-maxContributions).reverse()) {
    if (!room) break;
    const characters = Array.from(word.text);
    kept.unshift(
      characters.length > room
        ? { ...word, text: characters.slice(-room).join(''), truncated: true }
        : word,
    );
    room = Math.max(0, room - characters.length);
  }
  return kept;
}
