import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from './button';
import { frameAllow, frameDocument, readableText } from './html-document';
import { Skeleton } from './skeleton';

/** The markup of one file. */
function useMarkup(load: () => Promise<Blob>) {
  const [html, setHtml] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const source = useRef(load);
  source.current = load;
  useEffect(() => {
    let current = true;
    setFailed(false);
    source
      .current()
      .then((file) => file.text())
      .then(
        (value) => current && setHtml(value),
        () => current && setFailed(true),
      );
    return () => {
      current = false;
    };
  }, [attempt]);
  return { html, failed, retry: () => setAttempt((value) => value + 1) };
}

/**
 * An HTML file, first as its text. Its page runs only after a tap on this screen, in a frame
 * that reaches nothing of the app, and leaving the view removes the frame.
 */
export function HtmlView({
  load,
  name,
  page,
  showPage,
  shown,
}: {
  load: () => Promise<Blob>;
  name: string;
  /** The user asked for the page. */
  page: boolean;
  showPage: (page: boolean) => void;
  /** The text or the page is on screen. */
  shown: () => void;
}) {
  const { html, failed, retry } = useMarkup(load);
  const text = useMemo(() => (html === undefined ? undefined : readableText(html)), [html]);
  const report = useRef(shown);
  report.current = shown;
  useEffect(() => {
    if (!page && text) report.current();
  }, [page, text]);
  if (failed)
    return (
      <div role="alert" className="flex flex-1 flex-col items-start gap-2 px-4 py-3 text-sm">
        Couldn’t show the file.
        <Button variant="outline" size="sm" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 justify-end border-b border-line px-3 py-1">
        <Button disabled={html === undefined} onClick={() => showPage(!page)}>
          {page ? 'Show text' : 'Show page'}
        </Button>
      </div>
      {html === undefined && <Skeleton className="m-4 w-40" />}
      {page && html !== undefined && (
        <iframe
          title={name}
          sandbox="allow-scripts"
          allow={frameAllow}
          referrerPolicy="no-referrer"
          srcDoc={frameDocument(html)}
          onLoad={() => report.current()}
          className="min-h-0 w-full flex-1 border-0 bg-white"
        />
      )}
      {!page && text !== undefined && (
        <div
          role="document"
          aria-label={name}
          tabIndex={0}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-3"
        >
          <p className="mx-auto max-w-3xl break-words whitespace-pre-wrap">
            {text || 'This file has no readable text.'}
          </p>
        </div>
      )}
    </div>
  );
}
