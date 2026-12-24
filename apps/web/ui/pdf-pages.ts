import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist';

/** The most pixels one page is drawn with, also when it is enlarged. */
export const pagePixels = 4_000_000;

/** How many canvas pixels one CSS pixel of a page of that size gets. */
export function pixelScale(width: number, height: number, density: number): number {
  return Math.min(density, 2, Math.sqrt(pagePixels / (width * height)));
}

/** The visible pages and one neighbour on each side, counted from 1. */
export function pagesToDraw(visible: ReadonlySet<number>, pages: number): Set<number> {
  const wanted = new Set<number>();
  for (const page of visible)
    for (const near of [page - 1, page, page + 1]) if (near >= 1 && near <= pages) wanted.add(near);
  return wanted;
}

interface Drawn {
  canvas: HTMLCanvasElement;
  task?: RenderTask;
  page?: PDFPageProxy;
}

/** Draws pages into their boxes and gives their memory back when they leave the view. */
export class PdfPages {
  private readonly drawn = new Map<number, Drawn>();
  constructor(
    private readonly document: PDFDocumentProxy,
    private readonly box: (page: number) => HTMLElement | undefined,
    private readonly shown: (page: number) => void,
  ) {}
  /** Draws what is wanted and releases every other page. `width` is the CSS width of a page. */
  show(wanted: ReadonlySet<number>, width: number): void {
    for (const number of this.drawn.keys()) if (!wanted.has(number)) this.release(number);
    for (const number of wanted)
      if (this.drawn.get(number)?.canvas.dataset['width'] !== String(width))
        void this.draw(number, width);
  }
  release(number: number): void {
    const drawn = this.drawn.get(number);
    if (!drawn) return;
    this.drawn.delete(number);
    drawn.task?.cancel();
    // An empty canvas frees its pixels at once, before the element is collected.
    drawn.canvas.width = 0;
    drawn.canvas.height = 0;
    drawn.canvas.remove();
    drawn.page?.cleanup();
  }
  clear(): void {
    for (const number of this.drawn.keys()) this.release(number);
  }
  private async draw(number: number, width: number): Promise<void> {
    const box = this.box(number);
    if (!box) return;
    this.release(number);
    const canvas = box.ownerDocument.createElement('canvas');
    canvas.dataset['width'] = String(width);
    const entry: Drawn = { canvas };
    this.drawn.set(number, entry);
    try {
      const page = await this.document.getPage(number);
      if (this.drawn.get(number) !== entry) return;
      entry.page = page;
      const natural = page.getViewport({ scale: 1 });
      const height = (width * natural.height) / natural.width;
      box.style.aspectRatio = `${natural.width} / ${natural.height}`;
      const density = box.ownerDocument.defaultView?.devicePixelRatio ?? 1;
      const scale = (width / natural.width) * pixelScale(width, height, density);
      const viewport = page.getViewport({ scale });
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.className = 'block size-full';
      entry.task = page.render({ canvas, viewport });
      await entry.task.promise;
      if (this.drawn.get(number) !== entry) return;
      box.replaceChildren(canvas);
      this.shown(number);
    } catch {
      // A cancelled draw was released already. A failed one is dropped, so that it is tried again.
      if (this.drawn.get(number) === entry) this.release(number);
    }
  }
}
