import { joinsVoiceContribution, voiceContributionId } from '../contracts';
import type { DatabasePort, SessionId, TranscriptEntry } from '../contracts';

/** Which part of a transcript a read asks for. */
export type TranscriptRequest =
  { after: number } | { latest: true } | { before: number } | { around: number };

/** The oldest entries, which is where a read without a position starts. */
export const firstPage: TranscriptRequest = { after: 0 };

interface Row {
  sequence: number;
  value: string;
}

export interface TranscriptSlice {
  entries: TranscriptEntry[];
  /** The last entry's sequence, set when newer entries exist. */
  nextCursor?: number;
  /** The first entry's sequence, set when older entries exist. Only windows report it. */
  previousCursor?: number;
}

const entry = ({ sequence, value }: Row): TranscriptEntry => ({
  ...(JSON.parse(value) as TranscriptEntry),
  sequence,
});

function rows(
  db: DatabasePort,
  id: SessionId,
  [where, bound]: readonly [string, number],
  order: 'ASC' | 'DESC',
  limit: number,
) {
  return db
    .query(
      `SELECT sequence,value FROM transcript WHERE session_id=? AND ${where}?
        ORDER BY sequence ${order} LIMIT ?`,
    )
    .all(id, bound, limit) as Row[];
}

function exists(db: DatabasePort, id: SessionId, where: string, bound: number): boolean {
  return (
    db.query(`SELECT 1 FROM transcript WHERE session_id=? AND ${where}? LIMIT 1`).get(id, bound) !==
    null
  );
}

/** Entries after a sequence, oldest first. A cursor is the last sequence already read. */
function after(db: DatabasePort, id: SessionId, cursor: number, limit: number): TranscriptSlice {
  const found = rows(db, id, ['sequence>', cursor], 'ASC', limit + 1);
  return {
    entries: found.slice(0, limit).map(entry),
    ...(found.length > limit ? { nextCursor: found[limit - 1]!.sequence } : {}),
  };
}

/** A spoken turn arrives in fragments. A window never starts in the middle of one. */
const maxFragments = 200;
function whole(db: DatabasePort, id: SessionId, found: Row[]): Row[] {
  const first = found[0];
  if (!first) return found;
  const earlier = rows(db, id, ['sequence<', first.sequence], 'DESC', maxFragments);
  const start = entry(first);
  const contribution = voiceContributionId(start);
  let reach = 0;
  let chain = true;
  let previous = start;
  for (const [index, row] of earlier.entries()) {
    const candidate = entry(row);
    // An identified turn continues across other entries. Fragments without an ID only when adjacent.
    const identified =
      contribution !== undefined &&
      voiceContributionId(candidate) === contribution &&
      candidate.role === start.role &&
      candidate.providerGen === start.providerGen;
    if (identified || (chain && joinsVoiceContribution(candidate, previous, true))) {
      reach = index + 1;
      previous = candidate;
    } else chain = false;
    if (!chain && contribution === undefined) break;
  }
  return [...earlier.slice(0, reach).reverse(), ...found];
}

function window(db: DatabasePort, id: SessionId, rowsFound: Row[]): TranscriptSlice {
  const found = whole(db, id, rowsFound);
  const first = found[0]?.sequence;
  const last = found.at(-1)?.sequence;
  return {
    entries: found.map(entry),
    ...(last !== undefined && exists(db, id, 'sequence>', last) ? { nextCursor: last } : {}),
    ...(first !== undefined && exists(db, id, 'sequence<', first) ? { previousCursor: first } : {}),
  };
}

/** The window holds the requested sequence and splits the rest evenly around it. */
function around(db: DatabasePort, id: SessionId, sequence: number, limit: number): Row[] {
  const back = rows(db, id, ['sequence<=', sequence], 'DESC', limit);
  const ahead = rows(db, id, ['sequence>', sequence], 'ASC', limit);
  const forward = Math.min(ahead.length, Math.floor(limit / 2));
  const behind = Math.min(back.length, limit - forward);
  const more = Math.min(ahead.length, limit - behind);
  return [...back.slice(0, behind).reverse(), ...ahead.slice(0, more)];
}

/** One bounded read of a transcript, oldest entry first, however it is asked for. */
export function transcriptWindow(
  db: DatabasePort,
  id: SessionId,
  limit: number,
  request: TranscriptRequest,
): TranscriptSlice {
  if ('after' in request) return after(db, id, request.after, limit);
  if ('around' in request) return window(db, id, around(db, id, request.around, limit));
  const found =
    'before' in request
      ? rows(db, id, ['sequence<', request.before], 'DESC', limit)
      : rows(db, id, ['sequence>=', 0], 'DESC', limit);
  return window(db, id, found.reverse());
}
