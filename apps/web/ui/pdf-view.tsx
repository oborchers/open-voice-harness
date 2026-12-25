import { ZoomIn, ZoomOut } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { Button, IconButton } from './button';
import { openPdf } from './pdf-document';
import { pagesToDraw, PdfPages } from './pdf-pages';
import { Skeleton } from './skeleton';

interface Loaded {
  document: PDFDocumentProxy;
  /** Width by height of the first page, which holds the room of pages not drawn yet. */
  ratio: number;
}

/** The document of one file. Leaving the view frees it. */
function useDocument(load: () => Promise<Blob>) {
  const [loaded, setLoaded] = useState<Loaded>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const source = useRef(load);
  source.current = load;
  useEffect(() => {
    let current = true;
    let destroy: (() => Promise<void>) | undefined;
    const read = async () => {
      const file = await source.current();
      // Closed while it was loaded: no copy and no document is made of it.
      if (!current) return;
      const task = await openPdf(await file.arrayBuffer());
      destroy = () => task.destroy();
      if (!current) return destroy();
      const document = await task.promise;
      const first = (await document.getPage(1)).getViewport({ scale: 1 });
      if (current) setLoaded({ document, ratio: first.width / first.height });
    };
    setFailed(false);
    read().catch(() => current && setFailed(true));
    return () => {
      current = false;
      setLoaded(undefined);
      void destroy?.();
    };
  }, [attempt]);
  return { loaded, failed, retry: () => setAttempt((value) => value + 1) };
}

/** Draws the pages near the view, again when the view or the zoom changes its width. */
function usePages(loaded: Loaded | undefined, zoom: number, shown: () => void) {
  const scroller = useRef<HTMLDivElement>(null);
  const boxes = useRef(new Map<number, HTMLElement>());
  const report = useRef(shown);
  report.current = shown;
  useEffect(() => {
    const area = scroller.current;
    const view = area?.ownerDocument.defaultView;
    if (!area || !view || !loaded) return;
    const visible = new Set<number>();
    // A neighbour that is drawn ahead was not on screen.
    const pages = new PdfPages(
      loaded.document,
      (number) => boxes.current.get(number),
      (number) => visible.has(number) && report.current(),
    );
    const draw = () => {
      const width = boxes.current.get(1)?.clientWidth;
      if (width) pages.show(pagesToDraw(visible, loaded.document.numPages), width);
    };
    const seen = new view.IntersectionObserver(
      (entries) => {
        for (const { target, isIntersecting } of entries) {
          const number = Number((target as HTMLElement).dataset['page']);
          if (isIntersecting) visible.add(number);
          else visible.delete(number);
        }
        draw();
      },
      { root: area },
    );
    for (const box of boxes.current.values()) seen.observe(box);
    const resized = new view.ResizeObserver(draw);
    resized.observe(boxes.current.get(1)!);
    return () => {
      seen.disconnect();
      resized.disconnect();
      pages.clear();
    };
  }, [loaded, zoom]);
  return { scroller, boxes };
}

/** A PDF, drawn page by page. Links, forms and text selection are left to the download. */
export default function PdfView({
  load,
  name,
  shown,
}: {
  load: () => Promise<Blob>;
  name: string;
  /** A page is on screen. */
  shown: () => void;
}) {
  const { loaded, failed, retry } = useDocument(load);
  const [zoom, setZoom] = useState(1);
  const { scroller, boxes } = usePages(loaded, zoom, shown);
  const toggle = () => {
    const area = scroller.current!;
    // The same place of the document stays in view.
    const at = (area.scrollTop + area.clientHeight / 2) / area.scrollHeight;
    const next = zoom === 1 ? 2 : 1;
    setZoom(next);
    area.ownerDocument.defaultView?.requestAnimationFrame(() => {
      area.scrollTop = at * area.scrollHeight - area.clientHeight / 2;
      area.scrollLeft = (area.scrollWidth - area.clientWidth) / 2;
    });
  };
  if (failed)
    return (
      <div role="alert" className="flex flex-1 flex-col items-start gap-2 px-4 py-3 text-sm">
        Couldn’t show the PDF.
        <Button variant="outline" size="sm" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scroller}
        role="document"
        aria-label={name}
        tabIndex={0}
        className="sheet-scroll min-h-0 flex-1 overflow-auto overscroll-contain p-2"
      >
        {!loaded && <Skeleton className="m-2 w-40" />}
        {loaded && (
          <div
            className="mx-auto flex flex-col gap-2"
            style={{ width: `${zoom * 100}%`, maxWidth: `${zoom * 48}rem` }}
          >
            {Array.from({ length: loaded.document.numPages }, (_, index) => (
              <div
                key={index}
                ref={(box) => {
                  if (box) boxes.current.set(index + 1, box);
                  else boxes.current.delete(index + 1);
                }}
                data-page={index + 1}
                className="w-full shrink-0 bg-white"
                style={{ aspectRatio: loaded.ratio }}
              />
            ))}
          </div>
        )}
      </div>
      <p className="sr-only" role="status">
        {loaded ? `${loaded.document.numPages} pages` : 'Loading the PDF…'}
      </p>
      <IconButton
        label={zoom === 1 ? 'Zoom in' : 'Fit width'}
        variant="outline"
        className="absolute right-3 bottom-3 shadow-md"
        disabled={!loaded}
        onClick={toggle}
      >
        {zoom === 1 ? (
          <ZoomIn className="size-5" aria-hidden="true" />
        ) : (
          <ZoomOut className="size-5" aria-hidden="true" />
        )}
      </IconButton>
    </div>
  );
}
