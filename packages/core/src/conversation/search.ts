import { voiceBlockSteps, voiceBlockText } from '../contracts/transcript';
import type {
  Conversation,
  ConversationSearchHit,
  ConversationSearchPage,
  DatabasePort,
  SessionId,
  TranscriptEntry,
} from '../contracts';

interface SearchPosition {
  ordinal: number;
  sequence: number;
}

export interface SearchQuery {
  text: string;
  limit: number;
  after?: SearchPosition | undefined;
}

interface SearchHistory {
  ordinal: number;
  conversation: Conversation;
  pages: () => Iterable<TranscriptEntry[]>;
  exists: () => boolean;
}

export function* searchEntryPages(
  db: DatabasePort,
  id: SessionId,
  read: (cursor: number) => TranscriptEntry[],
): Iterable<TranscriptEntry[]> {
  // Complete the projection of the saved history even while this conversation is still growing.
  const last = db
    .query('SELECT sequence FROM transcript WHERE session_id=? ORDER BY sequence DESC LIMIT 1')
    .get(id) as { sequence: number } | null;
  let cursor = 0;
  while (last && cursor < last.sequence) {
    const entries = read(cursor);
    if (!entries.length) return;
    yield entries.filter(({ sequence }) => sequence <= last.sequence);
    cursor = entries.at(-1)!.sequence;
  }
}

function compactText(text: string): string {
  return text.normalize('NFC').replace(/\s+/gu, ' ').trim();
}

function snippet(text: string, matchText: RegExp): ConversationSearchHit['snippet'] | undefined {
  const clean = compactText(text);
  const match = matchText.exec(clean);
  if (!match) return;
  const before = clean.slice(0, match.index);
  const after = clean.slice(match.index + match[0].length);
  // Keep the excerpt bounded without splitting a Unicode code point.
  const left = Array.from(before.slice(-120));
  const right = Array.from(after.slice(0, 164));
  return {
    before: before.length > 120 || left.length > 60 ? `…${left.slice(-60).join('')}` : before,
    match: match[0],
    after: after.length > 164 || right.length > 82 ? `${right.slice(0, 82).join('')}…` : after,
  };
}

const workPerTurn = 2048;

export function* contributions(
  visible: TranscriptEntry[],
  blocks: ReadonlyMap<number, TranscriptEntry[]>,
  after = 0,
): Generator<{ entry: TranscriptEntry; kind: 'voice' | 'typed'; text: string } | number> {
  const shown = new Set<TranscriptEntry[]>();
  for (const entry of visible) {
    yield 1;
    const kind = entry.origin;
    if (entry.role === 'agent' || kind === 'agent' || entry.toolEvent) continue;
    const block = blocks.get(entry.sequence);
    if (block) {
      if (shown.has(block)) continue;
      shown.add(block);
    }
    if (entry.sequence > after)
      yield { entry, kind, text: block ? voiceBlockText(block) : entry.text };
  }
}

function* openingContext(
  entries: TranscriptEntry[],
  blocks: ReadonlyMap<number, TranscriptEntry[]>,
): Generator<number, string> {
  const excerpts: string[] = [];
  for (const value of contributions(entries, blocks)) {
    if (typeof value === 'number') {
      yield value;
      continue;
    }
    const text = compactText(value.text);
    if (!text) continue;
    const chars = Array.from(text.slice(0, 142));
    excerpts.push(chars.length > 69 ? `${chars.slice(0, 69).join('')}…` : text);
    if (excerpts.length === 2) break;
  }
  return excerpts.join(' · ');
}

function* matches(
  { ordinal, conversation, pages, exists }: SearchHistory,
  matchText: RegExp,
  after: SearchPosition | undefined,
): Generator<ConversationSearchHit | number> {
  yield 1;
  const sequence = after?.ordinal === ordinal ? after.sequence : -1;
  const entries: TranscriptEntry[] = [];
  for (const page of pages()) {
    entries.push(...page.filter(({ toolDelivery }) => !toolDelivery));
    yield page.length;
  }
  if (!exists()) return;
  const blocks = yield* voiceBlockSteps(entries);
  if (sequence < 0) {
    const title = snippet(conversation.title, matchText);
    if (title) {
      const preview = yield* openingContext(entries, blocks);
      yield {
        conversation,
        kind: 'title',
        time: conversation.lastActivityAt,
        snippet: title,
        ...(preview ? { preview } : {}),
      };
    }
  }
  for (const value of contributions(entries, blocks, sequence)) {
    if (typeof value === 'number') {
      yield value;
      continue;
    }
    const { entry, kind, text } = value;
    const excerpt = snippet(text, matchText);
    if (excerpt)
      yield {
        conversation,
        kind,
        sequence: entry.sequence,
        time: entry.time,
        snippet: excerpt,
      };
  }
}

export async function searchHistories(
  histories: Iterable<SearchHistory>,
  { text, limit, after }: SearchQuery,
  continueSearch?: () => Promise<boolean>,
): Promise<ConversationSearchPage | undefined> {
  const query = compactText(text);
  const hits: ConversationSearchHit[] = [];
  if (!query) return { hits };
  const matchText = new RegExp(RegExp.escape(query), 'iu');
  let nextCursor: string | undefined;
  let work = 0;
  for (const history of histories) {
    for (const step of matches(history, matchText, after)) {
      if (typeof step === 'number') {
        work += step;
        if (work < workPerTurn || !continueSearch) continue;
        work = 0;
        if (!(await continueSearch())) return;
        continue;
      }
      if (hits.length === limit) return { hits, nextCursor: nextCursor! };
      hits.push(step);
      nextCursor = `${history.ordinal}:${step.sequence ?? 0}`;
    }
  }
  return { hits };
}
