/** What the writing window does with a text. Pure, so that it can be checked by itself. */
import type { ArtifactRange } from '@ovh/core/contracts';

/** Where a caret stands after the text around it was replaced. */
export function movedCaret(at: number, before: string, after: string): number {
  const most = Math.min(before.length, after.length);
  let head = 0;
  while (head < most && before[head] === after[head]) head++;
  if (at <= head) return at;
  let tail = 0;
  while (tail < most - head && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  return at >= before.length - tail ? at + after.length - before.length : after.length - tail;
}

/** Enter at the end of a numbered thought starts the next one, a blank line below. */
export function nextThought(text: string, at: number): string | undefined {
  if (at < text.length && text[at] !== '\n') return;
  const line = text.slice(text.lastIndexOf('\n', at - 1) + 1, at);
  const found = /^(\d{1,4})\. .*\S/.exec(line);
  return found ? `\n\n${Number(found[1]) + 1}. ` : undefined;
}

/** The text in plain and marked runs, in order. */
export function runs(text: string, marks: readonly ArtifactRange[] = []) {
  const found: { text: string; marked: boolean }[] = [];
  let at = 0;
  for (const { start, end } of marks) {
    if (end <= start || start < at) continue;
    found.push({ text: text.slice(at, start), marked: false });
    found.push({ text: text.slice(start, end), marked: true });
    at = end;
  }
  found.push({ text: text.slice(at), marked: false });
  return found.filter((run) => run.text);
}

const heading = (name: string) => `## ${name}\n\n`;

/** Thoughts on several things stand under one heading each. */
export function withSection(text: string, first: string, next: string): string {
  const before = /^## /m.test(text) ? text : `${heading(first)}${text}`;
  return `${before.trimEnd()}\n\n${heading(next)}1. `;
}
