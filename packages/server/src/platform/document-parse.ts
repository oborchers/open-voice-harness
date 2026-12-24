import rehypeParse from 'rehype-parse';
import rehypeRemark from 'rehype-remark';
import remarkGfm from 'remark-gfm';
import remarkStringify from 'remark-stringify';
import { unified } from 'unified';

export interface DocumentJob {
  bytes: Uint8Array;
  mediaType: string;
  /** Folder of the character maps that PDF fonts of some languages need. */
  cMaps: string;
}

/**
 * Both modules are named literally, so the executable includes them. pdf.js otherwise loads
 * its worker by a path that the executable cannot resolve.
 */
async function loadPdf() {
  const warn = console.warn;
  // The executable has no canvas package. pdf.js reports that, and reading text needs none.
  console.warn = () => undefined;
  try {
    // The path names the build that the package provides for server runtimes.
    const worker: unknown =
      // @ts-expect-error The worker build ships without types.
      // eslint-disable-next-line ovh/obsolete-terms
      await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker;
    return await import('pdfjs-dist/legacy/build/pdf.mjs');
  } finally {
    console.warn = warn;
  }
}

async function pdfText({ bytes, cMaps }: DocumentJob): Promise<string> {
  const pdfjs = await loadPdf();
  const loading = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    cMapUrl: `${cMaps}/`,
    cMapPacked: true,
    disableFontFace: true,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  });
  try {
    const document = await loading.promise;
    const pages: string[] = [];
    let found = false;
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      const { items } = await page.getTextContent();
      const text = items
        .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
        .join('')
        .trim();
      found ||= text !== '';
      pages.push(`[Page ${number}]\n${text}`);
      page.cleanup();
    }
    // Page marks alone, as for a scan, are no text.
    return found ? pages.join('\n\n') : '';
  } finally {
    await loading.destroy();
  }
}

interface Node {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: Node[];
}

/** Embedded images would otherwise put their whole base64 data into the text. */
function dropEmbeddedData(node: Node): void {
  const source = node.properties?.['src'];
  if (typeof source === 'string' && source.startsWith('data:')) delete node.properties!['src'];
  const link = node.properties?.['href'];
  if (typeof link === 'string' && link.startsWith('data:')) delete node.properties!['href'];
  for (const child of node.children ?? []) dropEmbeddedData(child);
}

/** HTML without a declared character set is read as UTF-8. */
function decodeHtml(bytes: Uint8Array): string {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096));
  const declared = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1];
  try {
    return new TextDecoder(declared ?? 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

async function htmlText({ bytes }: DocumentJob): Promise<string> {
  const markdown = await unified()
    .use(rehypeParse)
    .use(() => (tree) => dropEmbeddedData(tree))
    .use(rehypeRemark)
    .use(remarkGfm)
    .use(remarkStringify)
    .process(decodeHtml(bytes));
  return String(markdown).trim();
}

const readers: Record<string, (job: DocumentJob) => Promise<string>> = {
  'application/pdf': pdfText,
  'text/html': htmlText,
};

/** The text of a PDF or HTML file. Empty when there is none or the file cannot be read. */
export async function parseDocument(job: DocumentJob): Promise<string> {
  try {
    return (await readers[job.mediaType]?.(job)) ?? '';
  } catch {
    return '';
  }
}
