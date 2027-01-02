/** Writing on the workbench: which text is written in, and feedback beside what it is about. */
import type { Artifact } from '@ovh/core/contracts';
import { createContext, useContext } from 'react';
import { surface } from './bench-geometry';
import type { BenchWindow } from './use-bench';

export interface Feedback {
  /** The text that is written. */
  text: string;
  /** What it is about, shown on the left. */
  about: string[];
  /** Where the divider stands, in units of the surface. */
  split: number;
  /** The question that lay there before and comes back afterwards. */
  before?: string | undefined;
}

export const divider = { start: 5200, least: 2800, most: 7200, step: 200 };

export interface Desk {
  /** The texts that lie on the workbench as windows of their own. */
  texts: ReadonlyMap<string, Artifact>;
  /** The one that is being written. */
  writing: string | undefined;
  /** The text that is to take the caret. */
  focus: string | undefined;
  focused: () => void;
  feedback: Feedback | undefined;
  /** What went wrong last. */
  failed: string | undefined;
  write: (ref: string) => void;
  newText: () => void;
  giveFeedback: (ref: string, title: string, topic?: string) => void;
  /** Puts one more thing beside the feedback. */
  addToFeedback: (window: BenchWindow) => void;
  /** Lays a feedback text beside what it is about again. */
  showAbout: (ref: string) => void;
  undoText: (ref: string) => void;
  divide: (at: number) => void;
  done: () => void;
}

export type GiveFeedback = Desk['giveFeedback'];

/** Absent where there is no workbench, as on a phone. */
export const FeedbackContext = createContext<GiveFeedback | undefined>(undefined);
export const useFeedback = () => useContext(FeedbackContext);

/** What feedback on a window is about: a part without an ID of its own belongs to its question. */
export const subjectOf = ({ ref, part }: BenchWindow, question: string | undefined): string =>
  !part || /^(art|upl|doc)_/.test(ref) ? ref : question!;

/** The windows on the left, in one column, or in two once there are more than three. */
function cells(count: number, width: number) {
  const across = count > 3 ? 2 : 1;
  const down = Math.ceil(count / across);
  const [w, h] = [Math.floor(width / across), Math.floor(surface.h / Math.max(down, 1))];
  return Array.from({ length: count }, (_, at) => ({
    x: (at % across) * w,
    y: Math.floor(at / across) * h,
    w,
    h,
  }));
}

/**
 * The windows as they stand for feedback: what it is about large on the left, the text on the
 * right. The others are out of sight and keep their places, as nothing of this is stored.
 */
export function sideBySide(
  windows: BenchWindow[],
  { text, about, split }: Feedback,
): BenchWindow[] {
  const asked = new Set(
    windows.filter(({ part, ref }) => !part && about.includes(ref)).map(({ item }) => item),
  );
  const subjects = windows.filter(
    ({ ref, part, item }) => ref !== text && (about.includes(ref) || (!!part && asked.has(item))),
  );
  const places = cells(subjects.length, split);
  return windows.map((window) => {
    if (window.ref === text && !window.part)
      return { ...window, rect: { x: split, y: 0, w: surface.w - split, h: surface.h } };
    const at = subjects.indexOf(window);
    return at < 0 ? { ...window, hidden: true } : { ...window, rect: places[at]! };
  });
}
