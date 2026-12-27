import type { ArtifactRange } from '../contracts';

export interface TextEdit {
  old: string;
  new: string;
}

/** Why no replacement was made. `edit` counts from 1. */
export interface EditProblem {
  code: 'empty_old' | 'text_not_found' | 'ambiguous_text' | 'overlapping_edits';
  edit: number;
  count?: number;
}

/** Every start of `part`, including starts that overlap. */
export function starts(text: string, part: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(part); at >= 0; at = text.indexOf(part, at + 1)) found.push(at);
  return found;
}

interface Placed extends TextEdit {
  start: number;
  edit: number;
}

function place(text: string, edits: TextEdit[]): Placed[] | EditProblem {
  const placed: Placed[] = [];
  for (const [index, change] of edits.entries()) {
    const edit = index + 1;
    if (!change.old) return { code: 'empty_old', edit };
    const found = starts(text, change.old);
    if (!found.length) return { code: 'text_not_found', edit };
    if (found.length > 1) return { code: 'ambiguous_text', edit, count: found.length };
    placed.push({ ...change, start: found[0]!, edit });
  }
  placed.sort((a, b) => a.start - b.start);
  const clash = placed.find((next, index) => {
    const before = placed[index - 1];
    return before && before.start + before.old.length > next.start;
  });
  return clash ? { code: 'overlapping_edits', edit: clash.edit } : placed;
}

/**
 * All replacements or none. Every passage is looked up in the text as it was, and everything
 * outside the passages stays as it was, character for character.
 */
export function replacePassages(
  text: string,
  edits: TextEdit[],
): { text: string; ranges: ArtifactRange[] } | { problem: EditProblem } {
  const placed = place(text, edits);
  if (!Array.isArray(placed)) return { problem: placed };
  const ranges: ArtifactRange[] = [];
  let result = '';
  let copied = 0;
  for (const { start, old, new: next } of placed) {
    result += text.slice(copied, start);
    if (old !== next) ranges.push({ start: result.length, end: result.length + next.length });
    result += next;
    copied = start + old.length;
  }
  return { text: result + text.slice(copied), ranges };
}

/** The part of `after` between the start and the end that it shares with `before`. */
export function changedRange(before: string, after: string): ArtifactRange {
  const shortest = Math.min(before.length, after.length);
  let start = 0;
  while (start < shortest && before[start] === after[start]) start++;
  let tail = 0;
  while (tail < shortest - start && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  return { start, end: after.length - tail };
}
