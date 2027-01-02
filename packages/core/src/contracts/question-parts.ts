import type { Decision, DecisionDetail, DecisionOption } from './generated';

/** The letter that stands before an option on screen. The sender's own ID is not for reading. */
export const letter = (at: number): string =>
  at < 26 ? String.fromCharCode(65 + at) : String(at + 1);

export interface Reference {
  id: string;
  /** The options that point to it, such as "A Grey". */
  option?: string;
}

const artifactIds = /\bart_[0-9A-HJKMNP-TV-Z]{26}\b/g;

/** Everything a question points to: its references, its options and what an approved text names. */
export function referenced({ refs = [], approval, ...content }: Decision['content']): Reference[] {
  const options: readonly DecisionOption[] = content.options ?? [];
  const named: readonly string[] = approval?.text.match(artifactIds) ?? [];
  const ids = [...options.flatMap(({ ref }) => (ref ? [ref] : [])), ...refs, ...named];
  return [...new Set(ids)].map((id) => {
    const option = options
      .flatMap(({ ref, label }, at) => (ref === id ? [`${letter(at)} ${label}`] : []))
      .join(', ');
    return { id, ...(option ? { option } : {}) };
  });
}

/** Up to this length a context alone stands under the question instead of beside it. */
const short = 300;

/** Up to three facts of this length stand there too. */
const brief = 80;

const many = (details: readonly DecisionDetail[]) =>
  details.length > 3 || details.some(({ label, value }) => label.length + value.length > brief);

/** One thing that a question rests on and that shows beside it, on the card and the workbench. */
export interface QuestionPart {
  /** reply, facts, context, approval or the ID of what the question refers to. */
  part: string;
  /** The letters of the options that point to it, such as "A". */
  letter?: string;
}

const lettersOf = (options: readonly DecisionOption[], id: string) =>
  options.flatMap(({ ref }, at) => (ref === id ? [letter(at)] : [])).join(', ');

/**
 * What the sender gave to look at beside the question, in the order it shows. Without any of it,
 * short facts and a short context stand under the question itself.
 */
export function basisParts({
  content,
  report,
}: Pick<Decision, 'content' | 'report'>): QuestionPart[] {
  const { context = '', details = [], options = [], approval } = content;
  const refs = referenced(content);
  if (!(report || many(details) || approval || refs.length || context.length > short)) return [];
  const own = [
    report && 'reply',
    details.length && 'facts',
    context && 'context',
    approval && 'approval',
  ].flatMap((part) => (part ? [{ part }] : []));
  return [
    ...own,
    ...refs.map(({ id }) => {
      const letters = lettersOf(options, id);
      return { part: id, ...(letters && { letter: letters }) };
    }),
  ];
}
