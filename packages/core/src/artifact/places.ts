import {
  firstStepsBlock,
  InputError,
  parseSteps,
  type ArtifactData,
  type ArtifactRange,
  type MarkdownTree,
} from '../contracts';
import { starts } from './edits';
import { markdown } from './markdown';

/** A part of a shown text that a sender asks to be taken to. */
export interface Spot {
  step?: number;
  range?: ArtifactRange;
}

/** Why a text opens without the jump that was asked for. */
export interface PlaceProblem {
  place: 'text_not_found' | 'ambiguous_text' | 'no_step' | 'view_only';
  /** How often the passage occurs, or how many steps there are. */
  count?: number;
}

function rangeOf({ position }: MarkdownTree): ArtifactRange {
  return { start: position!.start.offset!, end: position!.end.offset! };
}

function diagram(text: string): MarkdownTree | undefined {
  return firstStepsBlock(markdown.parse(text));
}

function wording({ value, children }: MarkdownTree): string {
  return value ?? (children ?? []).map(wording).join('');
}

function headings(node: MarkdownTree): MarkdownTree[] {
  if (node.type === 'heading') return [node];
  return (node.children ?? []).flatMap(headings);
}

/** A heading by its words, else a passage of the source that occurs exactly once. */
function passage(text: string, at: string): Spot | PlaceProblem {
  const wanted = at.trim();
  const named = headings(markdown.parse(text)).filter(
    (heading) => wording(heading).trim() === wanted,
  );
  if (named.length === 1) return { range: rangeOf(named[0]!) };
  const found = starts(text, at);
  if (!found.length) return { place: 'text_not_found' };
  if (found.length > 1) return { place: 'ambiguous_text', count: found.length };
  return { range: { start: found[0]!, end: found[0]! + at.length } };
}

function stepSpot(text: string, step: number): Spot | PlaceProblem {
  const block = diagram(text);
  const read = block && parseSteps(block.value!);
  const count = read && 'steps' in read ? read.steps.length : 0;
  return step <= count ? { step, range: rangeOf(block!) } : { place: 'no_step', count };
}

/** Where a step or a passage stands in a text. A file is shown whole. */
export function findSpot(
  { text, file }: ArtifactData,
  wanted: { at?: string | undefined; step?: number | undefined },
): Spot | PlaceProblem {
  if (file) return { place: 'view_only' };
  return wanted.step === undefined ? passage(text, wanted.at!) : stepSpot(text, wanted.step);
}

/**
 * Refuses a diagram that cannot be drawn. A block that the text already held stays, so an older
 * text can still be changed around it.
 */
export function checkDiagram(text: string, before?: string): void {
  const block = diagram(text);
  if (!block || before?.includes(block.value!)) return;
  const read = parseSteps(block.value!);
  if ('problem' in read) throw new InputError(`${read.problem}. Nothing was changed.`);
}
