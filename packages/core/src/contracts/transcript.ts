import type { TranscriptEntry } from './generated';

const adjacentGapMs = 20_000;
const overlapGapMs = 1_000;
const earliestGapMs = -5_000;

function gap(previous: TranscriptEntry, next: TranscriptEntry): number {
  if (previous.providerTiming && next.providerTiming)
    return next.providerTiming.startMs - previous.providerTiming.endMs;
  return Date.parse(next.time) - Date.parse(previous.time);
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

export function transcriptTitle(text: string): string {
  return Array.from(text.replace(/\s+/gu, ' ').trim()).slice(0, 120).join('');
}
