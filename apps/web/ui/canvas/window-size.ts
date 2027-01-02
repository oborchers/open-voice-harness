import { questionParts } from './model';

/* How tall a window wants to be for what it holds, guessed before anything is loaded. */

export interface Tall {
  /** The height that shows its content. */
  want: number;
  /** The most it can use of a column with room to spare. */
  max: number;
}

export interface Content {
  /** The question. A sheet or a text has none: its head names it. */
  question?: string | undefined;
  recommendation?: string | undefined;
  options?: readonly { label: string }[] | undefined;
  facts?: readonly unknown[] | undefined;
  text?: string | undefined;
  /** How many referenced things it shows. */
  shown: number;
}

/** The mean width of a character and the heights of the lines of a window. */
const type = { char: 8.2, line: 20, question: 21 };

/** A text of a conversation, whose length is not known yet. */
const unknownText = { want: 130, max: 260 };

const rows = (text: string, char: number, width: number) =>
  Math.max(1, Math.ceil((text.length * char) / width));

/** Markdown as it is drawn: rows of a table are higher, blank lines give a small gap. */
function textHeight(text: string, width: number): number {
  const { char, line } = type;
  return text.split('\n').reduce((height, row) => {
    if (row.startsWith('|')) return height + (row.includes('---') ? 0 : 40);
    return height + (row.trim() ? rows(row, char * 0.9, width) * line : 8);
  }, 0);
}

function wordsHeight(content: Content, width: number): number {
  const { question, recommendation, options, facts, text } = content;
  let height = 0;
  if (question) {
    // Only what is asked first is bold; a long rest shows its first lines.
    const { lead, rest } = questionParts(question);
    height += rows(lead, type.char, width) * type.question + 8;
    if (rest) height += Math.min(4, rows(rest, type.char * 0.9, width)) * type.line + 8;
  }
  if (recommendation) height += rows(recommendation, type.char * 0.9, width) * type.line + 8;
  if (options?.length)
    height += rows(options.map(({ label }) => label).join(', '), type.char, width) * type.line + 8;
  if (facts?.length) height += facts.length * (type.line + 2) + 8;
  if (text && !facts?.length) height += textHeight(text, width) + 8;
  return height;
}

/** The height of a window of this width: its head, its words and what it shows. */
export const tallness =
  (content: Content) =>
  (width: number): Tall => {
    const inner = width - 26;
    const words = 62 + wordsHeight(content, inner);
    const { shown, question, text } = content;
    if (shown && !question && !text) return unknownText;
    // One thing to look at takes a good part of a page, two stand side by side.
    if (shown === 1) return { want: words + inner * 0.6, max: words + inner * 1.2 };
    if (shown) return { want: words + inner * 0.4, max: words + inner * 0.7 };
    const want = Math.min(words, 420);
    // Words alone stretch little: a window is not to stand half empty.
    return { want, max: Math.min(words * 1.1, 520) };
  };

/** The same once the words are drawn and their height is known. Words are never stretched. */
export const measured =
  (words: number, shown: number) =>
  (width: number): Tall => {
    const inner = width - 26;
    if (shown === 1) return { want: words + inner * 0.5, max: words + inner * 1.2 };
    if (shown) return { want: words + inner * 0.4, max: words + inner * 0.6 };
    const want = Math.min(words, 640);
    return { want, max: want };
  };
