import { useEffect, useRef, useState } from 'react';
import { Button } from './button';
import { frameAllow, frameDocument } from './html-document';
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
 * An HTML file as its page, in a frame that reaches nothing of the app. Leaving the view
 * removes the frame. A held page waits for a tap.
 */
export function HtmlView({
  load,
  name,
  held,
  start,
  shown,
}: {
  load: () => Promise<Blob>;
  name: string;
  /** The page was open before the app loaded, so it does not run unasked. */
  held: boolean;
  start: () => void;
  /** The page has loaded. */
  shown: () => void;
}) {
  const { html, failed, retry } = useMarkup(load);
  if (failed)
    return (
      <div role="alert" className="flex flex-1 flex-col items-start gap-2 px-4 py-3 text-sm">
        Couldn’t show the file.
        <Button variant="outline" size="sm" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  if (held)
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <Button variant="outline" onClick={start}>
          Show page
        </Button>
      </div>
    );
  if (html === undefined)
    return (
      <div className="min-h-0 flex-1">
        <Skeleton className="m-4 w-40" />
      </div>
    );
  return (
    <iframe
      title={name}
      sandbox="allow-scripts"
      allow={frameAllow}
      referrerPolicy="no-referrer"
      srcDoc={frameDocument(html)}
      onLoad={shown}
      className="min-h-0 w-full flex-1 border-0 bg-white"
    />
  );
}
