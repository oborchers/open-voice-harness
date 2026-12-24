import type * as PdfJs from 'pdfjs-dist';

declare const OVH_ASSET_BASE: string | undefined;
const base = () => `${typeof OVH_ASSET_BASE === 'undefined' ? '' : OVH_ASSET_BASE}/pdf`;

let library: Promise<typeof PdfJs> | undefined;

/** pdf.js is a shipped asset of its own, loaded when the first PDF is shown. */
function pdfjs(): Promise<typeof PdfJs> {
  // The address is built at run time, so the bundler leaves it to the browser.
  library ??= (import(`${base()}/pdf.min.mjs`) as Promise<typeof PdfJs>).then((loaded) => {
    loaded.GlobalWorkerOptions.workerSrc = `${base()}/pdf.worker.min.mjs`;
    return loaded;
  });
  // A failed load is tried again with the next file.
  library.catch(() => (library = undefined));
  return library;
}

/** Destroying the task frees the document and ends its worker. */
export async function openPdf(bytes: ArrayBuffer): Promise<PdfJs.PDFDocumentLoadingTask> {
  const { getDocument } = await pdfjs();
  return getDocument({
    data: new Uint8Array(bytes),
    wasmUrl: `${base()}/wasm/`,
    standardFontDataUrl: `${base()}/standard_fonts/`,
  });
}
