import type { TranscriptEntry } from './generated';

const adjacentGapMs = 20_000;
const overlapGapMs = 1_000;
const earliestGapMs = -5_000;

function gap(previous: TranscriptEntry, next: TranscriptEntry): number {
  if (previous.providerTiming && next.providerTiming)
    return next.providerTiming.startMs - previous.providerTiming.endMs;
  return Date.parse(next.time) - Date.parse(previous.time);
}

function interruptionBetween(previous: TranscriptEntry, next: TranscriptEntry): boolean {
  return (previous.hearing === 'interrupted') !== (next.hearing === 'interrupted');
}

function followsWithin(previous: TranscriptEntry, next: TranscriptEntry, limit: number): boolean {
  const elapsed = gap(previous, next);
  return elapsed >= earliestGapMs && elapsed <= limit;
}

export function voiceContributionId(entry: TranscriptEntry): string | undefined {
  if (entry.origin !== 'voice' || entry.role === 'agent') return;
  return entry.role === 'user' ? (entry.inputId ?? entry.responseId) : entry.responseId;
}

export function voiceOverlapOpen(previous: TranscriptEntry, next: TranscriptEntry): boolean {
  return (
    next.origin === 'voice' &&
    next.providerGen === previous.providerGen &&
    followsWithin(previous, next, overlapGapMs)
  );
}

export function joinsVoiceContribution(
  previous: TranscriptEntry,
  next: TranscriptEntry,
  adjacent: boolean,
): boolean {
  if (
    previous.origin !== 'voice' ||
    next.origin !== 'voice' ||
    previous.role !== next.role ||
    previous.providerGen !== next.providerGen
  )
    return false;
  const id = voiceContributionId(previous);
  const nextId = voiceContributionId(next);
  if (id !== undefined || nextId !== undefined) return id === nextId;
  if (interruptionBetween(previous, next)) return false;
  if (adjacent) {
    const limit = previous.providerTiming && next.providerTiming ? overlapGapMs : adjacentGapMs;
    return followsWithin(previous, next, limit);
  }
  // With no ID, only bridge a brief overlap when the next fragment looks like a continuation.
  return (
    voiceOverlapOpen(previous, next) &&
    /[\p{L}\p{N}]$/u.test(previous.text.trimEnd()) &&
    /^\s*[\p{Ll},]/u.test(next.text)
  );
}

type TimedEntry = TranscriptEntry & {
  providerTiming: NonNullable<TranscriptEntry['providerTiming']>;
};
type VoiceBlocks = Map<number, TranscriptEntry[]>;

function isTimed(entry: TranscriptEntry): entry is TimedEntry {
  return entry.providerTiming !== undefined;
}

function audioOrder(a: TimedEntry, b: TimedEntry): number {
  return a.providerTiming.startMs - b.providerTiming.startMs || a.sequence - b.sequence;
}

function addFragment<K, T>(groups: Map<K, T[]>, key: K, entry: T): void {
  const group = groups.get(key);
  if (group) group.push(entry);
  else groups.set(key, [entry]);
}

function* indexBlock(blocks: VoiceBlocks, fragments: TranscriptEntry[]): Generator<number, void> {
  for (const entry of fragments) {
    blocks.set(entry.sequence, fragments);
    yield 1;
  }
}

function* indexTimedBlocks(blocks: VoiceBlocks, entries: TimedEntry[]): Generator<number, void> {
  let fragments: TimedEntry[] = [];
  let end = -Infinity;
  for (let entry of entries.sort(audioOrder)) {
    yield 1;
    const { startMs, endMs } = entry.providerTiming;
    const previous = fragments.at(-1);
    if (previous && (startMs > end + overlapGapMs || interruptionBetween(previous, entry))) {
      entry = startTimedBlock(entry, fragments);
      yield* indexBlock(blocks, fragments);
      fragments = [];
      end = -Infinity;
    }
    fragments.push(previous ? entry : startTimedBlock(entry, fragments));
    end = Math.max(end, endMs);
  }
  if (fragments.length) yield* indexBlock(blocks, fragments);
}

/** A provider may prefix the next utterance with the previous sentence's delayed ending. */
function startTimedBlock(entry: TimedEntry, preceding: TimedEntry[]): TimedEntry {
  const prefix = /^\s*([.!?]+)\s*/u.exec(entry.text);
  if (!prefix) return entry;
  const previous = preceding.at(-1);
  if (previous) {
    const text = previous.text.trimEnd();
    preceding[preceding.length - 1] = {
      ...previous,
      text: /[.!?…]$/u.test(text) ? text : text + prefix[1],
    };
  }
  // Project corrected fragments without changing the provider's stored transcript evidence.
  return { ...entry, text: entry.text.slice(prefix[0].length) };
}

function earlierUntimedBlock(
  recent: Map<TranscriptEntry['role'], TranscriptEntry[]>,
  entry: TranscriptEntry,
  previous: TranscriptEntry | undefined,
): TranscriptEntry[] | undefined {
  const block = recent.get(entry.role);
  const last = block?.at(-1);
  if (last && joinsVoiceContribution(last, entry, last === previous)) return block;
}

/** Project sequence-ordered transcript entries. Each fragment points to its block in text order. */
export function voiceBlocks(entries: readonly TranscriptEntry[]): VoiceBlocks {
  const projection = voiceBlockSteps(entries);
  let step = projection.next();
  while (!step.done) step = projection.next();
  return step.value;
}

/** Yield progress while building the same projection for a long-running search. */
export function* voiceBlockSteps(
  entries: readonly TranscriptEntry[],
): Generator<number, VoiceBlocks> {
  const identified = new Map<string, TranscriptEntry[]>();
  const timed = new Map<string, TimedEntry[]>();
  const untimed: TranscriptEntry[][] = [];
  const recent = new Map<TranscriptEntry['role'], TranscriptEntry[]>();
  let previous: TranscriptEntry | undefined;
  for (const entry of entries) {
    yield 1;
    if (entry.role === 'agent' || entry.toolEvent) continue;
    if (entry.origin !== 'voice') {
      recent.clear();
      previous = undefined;
      continue;
    }
    const id = voiceContributionId(entry);
    const scope = [entry.role, entry.providerGen];
    if (id !== undefined) addFragment(identified, JSON.stringify([...scope, id]), entry);
    else if (isTimed(entry)) addFragment(timed, JSON.stringify(scope), entry);
    else {
      const current = earlierUntimedBlock(recent, entry, previous);
      if (current) current.push(entry);
      else {
        const block = [entry];
        untimed.push(block);
        recent.set(entry.role, block);
      }
    }
    if (id !== undefined || isTimed(entry)) recent.delete(entry.role);
    previous = entry;
  }
  const blocks: VoiceBlocks = new Map();
  for (const fragments of identified.values())
    yield* indexBlock(blocks, fragments.every(isTimed) ? fragments.sort(audioOrder) : fragments);
  for (const fragments of timed.values()) yield* indexTimedBlocks(blocks, fragments);
  for (const fragments of untimed) yield* indexBlock(blocks, fragments);
  return blocks;
}

export function voiceBlockText(fragments: readonly TranscriptEntry[]): string {
  return fragments.map(({ text }) => text).join('');
}

export function transcriptItemId(entry: TranscriptEntry): string {
  return entry.role === 'assistant' && entry.typedMessageId
    ? entry.typedMessageId
    : String(entry.sequence);
}

export function transcriptTitle(text: string): string {
  return Array.from(text.replace(/\s+/gu, ' ').trim()).slice(0, 120).join('');
}
