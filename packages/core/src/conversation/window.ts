import { voiceBlocks } from '../contracts';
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

/** The most entries one window reads, which bounds a very long spoken turn. */
const maxEntries = 1000;

/** The first entry of the message each entry belongs to. Delivery records show nothing. */
type Starts = (number | undefined)[];

/**
 * Groups entries the way the transcript shows them: the fragments of one spoken turn by the
 * shared voice rule, and adjacent tool calls as one row.
 */
function messageStarts(entries: readonly TranscriptEntry[]): Starts {
  const blocks = voiceBlocks(entries.filter((candidate) => !candidate.toolDelivery));
  const starts = new Map<unknown, number>();
  let tools: object | undefined;
  return entries.map((candidate, index) => {
    if (candidate.toolDelivery) return;
    tools = candidate.toolEvent ? (tools ?? {}) : undefined;
    const message = tools ?? blocks.get(candidate.sequence) ?? candidate;
    const start = starts.get(message) ?? index;
    starts.set(message, start);
    return start;
  });
}

const isResult = ({ toolEvent }: TranscriptEntry) =>
  toolEvent?.kind === 'tool_result' || toolEvent?.kind === 'agent_result';

/** Whether a window may begin here: no message reaches across, and no result loses its call. */
function cuts(entries: readonly TranscriptEntry[], starts: Starts): boolean[] {
  const found = entries.map(() => false);
  let reach = entries.length;
  for (let index = entries.length - 1; index >= 0; index--) {
    const start = starts[index];
    if (start === undefined) continue;
    reach = Math.min(reach, start);
    found[index] = reach === index && !isResult(entries[index]!);
  }
  return found;
}

/**
 * Where a window of the last messages before `end` begins. `partial` says that entries
 * exist before the first one, so the first one may continue an earlier message.
 */
function firstOf(
  { starts, cut }: { starts: Starts; cut: boolean[] },
  { end, latest, messages, partial }: Bounds,
): number {
  let count = 0;
  let begin: number | undefined;
  for (let index = end - 1; index >= (partial ? 1 : 0); index--) {
    if (starts[index] === index) count++;
    if (index > latest || !cut[index]) continue;
    begin = index;
    if (count >= messages) return index;
  }
  // The start of the transcript, or one message so long that the entry limit cuts it.
  return partial ? (begin ?? 0) : 0;
}

interface Bounds {
  end: number;
  /** The window begins here at the latest. */
  latest: number;
  messages: number;
  partial: boolean;
}

/** The newest messages below a sequence. */
function before(
  db: DatabasePort,
  id: SessionId,
  bound: number,
  messages: number,
): TranscriptEntry[] {
  const found = rows(db, id, ['sequence<', bound], 'DESC', maxEntries + 1);
  const partial = found.length > maxEntries;
  const entries = found.slice(0, maxEntries).reverse().map(entry);
  const starts = messageStarts(entries);
  const end = entries.length;
  const bounds = { end, latest: end - 1, messages, partial };
  return entries.slice(firstOf({ starts, cut: cuts(entries, starts) }, bounds));
}

/** Where a window around `target` ends: after half of its messages, or more near the start. */
function endAround(starts: Starts, cut: boolean[], target: number, messages: number): number {
  const upTo = starts.filter((start, index) => start === index && index <= target).length;
  const wanted = Math.max(Math.floor(messages / 2), messages - upTo);
  let count = 0;
  for (let index = target + 1; index < starts.length; index++) {
    if (cut[index] && count >= wanted) return index;
    if (starts[index] === index) count++;
  }
  return starts.length;
}

/** The window holds the requested sequence and splits the rest evenly around it. */
function around(db: DatabasePort, id: SessionId, sequence: number, messages: number) {
  const half = maxEntries / 2;
  const back = rows(db, id, ['sequence<=', sequence], 'DESC', half + 1);
  const ahead = rows(db, id, ['sequence>', sequence], 'ASC', half);
  const partial = back.length > half;
  const behind = back.slice(0, half).reverse();
  const entries = [...behind, ...ahead].map(entry);
  const starts = messageStarts(entries);
  const cut = cuts(entries, starts);
  const target = Math.max(behind.length - 1, 0);
  const end = endAround(starts, cut, target, messages);
  const latest = starts[target] ?? target;
  return entries.slice(firstOf({ starts, cut }, { end, latest, messages, partial }), end);
}

function window(db: DatabasePort, id: SessionId, entries: TranscriptEntry[]): TranscriptSlice {
  const first = entries[0]?.sequence;
  const last = entries.at(-1)?.sequence;
  return {
    entries,
    ...(last !== undefined && exists(db, id, 'sequence>', last) ? { nextCursor: last } : {}),
    ...(first !== undefined && exists(db, id, 'sequence<', first) ? { previousCursor: first } : {}),
  };
}

/**
 * One bounded read of a transcript, oldest entry first, however it is asked for. A forward page
 * counts entries. A window counts the messages shown and never begins inside one.
 */
export function transcriptWindow(
  db: DatabasePort,
  id: SessionId,
  limit: number,
  request: TranscriptRequest,
): TranscriptSlice {
  if ('after' in request) return after(db, id, request.after, limit);
  if ('around' in request) return window(db, id, around(db, id, request.around, limit));
  const bound = 'before' in request ? request.before : Number.MAX_SAFE_INTEGER;
  return window(db, id, before(db, id, bound, limit));
}
