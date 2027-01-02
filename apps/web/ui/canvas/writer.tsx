/**
 * The writing window: a calm line in larger type that the user types in at any time, with the
 * last change of someone else marked for a moment.
 */
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import type { Artifact } from '@ovh/core/contracts';
import { bringIntoView } from '../change-view';
import type { Ports } from '../hooks';
import { useWritten } from './use-written';
import { movedCaret, nextThought, runs } from './writing-text';

/** A text that arrives from elsewhere leaves the caret between the same words. */
function useCaret(draft: string) {
  const field = useRef<HTMLTextAreaElement>(null);
  const caret = useRef({ text: draft, start: 0, end: 0 });
  const note = () => {
    const { value, selectionStart: start, selectionEnd: end } = field.current!;
    caret.current = { text: value, start, end };
  };
  useLayoutEffect(() => {
    const { text, start, end } = caret.current;
    if (text === draft || !field.current) return;
    const [from, to] = [movedCaret(start, text, draft), movedCaret(end, text, draft)];
    caret.current = { text: draft, start: from, end: to };
    if (field.current.ownerDocument.activeElement === field.current)
      field.current.setSelectionRange(from, to);
  }, [draft]);
  return { field, note };
}

/** Takes the caret once when asked, at the end of what is there. */
function useFocusOnce(
  field: { current: HTMLTextAreaElement | null },
  focus: boolean,
  done: () => void,
) {
  const after = useRef(done);
  useEffect(() => {
    after.current = done;
  });
  useEffect(() => {
    if (!focus || !field.current) return;
    field.current.focus({ preventScroll: true });
    field.current.setSelectionRange(field.current.value.length, field.current.value.length);
    after.current();
  }, [field, focus]);
}

interface WriterProps {
  ports: Ports;
  artifact: Artifact;
  /** Takes the caret once, as after "New text". */
  focus: boolean;
  focused: () => void;
}

export function Writer({ ports, artifact, focus, focused }: WriterProps) {
  const { draft, marks, failed, type, save } = useWritten(ports, artifact);
  const { field, note } = useCaret(draft);
  const area = useRef<HTMLDivElement>(null);
  useFocusOnce(field, focus, focused);
  // The change of someone else comes into view, but never under the fingers of the user.
  useEffect(() => {
    const mark = area.current?.querySelector('mark');
    if (!mark || field.current?.ownerDocument.activeElement === field.current) return;
    bringIntoView(area.current!, mark);
  }, [marks, field]);
  const numbered = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    const input = event.currentTarget;
    const next = nextThought(input.value, input.selectionStart);
    if (!next || input.selectionStart !== input.selectionEnd) return;
    event.preventDefault();
    input.setRangeText(next, input.selectionStart, input.selectionEnd, 'end');
    note();
    type(input.value);
  };
  return (
    <div ref={area} className="writer">
      <div className="writer-page">
        <div className="writer-marks" aria-hidden="true">
          {runs(draft, marks).map((run, at) =>
            run.marked ? <mark key={at}>{run.text}</mark> : run.text,
          )}
          {'\u{200b}'}
        </div>
        <textarea
          ref={field}
          data-writer=""
          aria-label={`Text of ${artifact.data.title}`}
          value={draft}
          onChange={(event) => {
            note();
            type(event.target.value);
          }}
          onSelect={note}
          onBlur={save}
          onKeyDown={numbered}
        />
      </div>
      {failed && (
        <p role="alert" className="writer-failed">
          Not saved yet. It is tried again.
        </p>
      )}
    </div>
  );
}
