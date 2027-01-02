import type { openPdf } from '../pdf-document';

/** Wide enough to stay sharp in a large window. */
const width = 900;

/** The first page of a PDF as a picture, which costs nothing to show once it is drawn. */
export async function pdfPicture(load: () => Promise<Blob>, open: typeof openPdf): Promise<string> {
  const task = await open(await (await load()).arrayBuffer());
  try {
    const page = await (await task.promise).getPage(1);
    const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    await page.render({ canvas, viewport }).promise;
    return canvas.toDataURL('image/png');
  } finally {
    await task.destroy();
  }
}
