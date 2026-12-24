import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { DocumentJob } from './document-parse';
import { webRoot } from './web-build';

const extractionDeadline = 20_000;
const readable = ['application/pdf', 'text/html'];

export function readableDocument(mediaType: string): boolean {
  return readable.includes(mediaType);
}

/**
 * A source run reads the worker and the character maps from the checkout. The compiled
 * executable holds the worker as a second entry point, named relative to the checkout,
 * and ships the character maps beside itself.
 */
function locations() {
  const { directory, source } = webRoot();
  const worker = 'packages/server/src/platform/document-text-worker.ts';
  if (!source) return { worker: `./${worker}`, cMaps: join(directory, 'cmaps') };
  const pdf = createRequire(import.meta.url).resolve('pdfjs-dist/package.json');
  return { worker: join(source, worker), cMaps: join(dirname(pdf), 'cmaps') };
}

/**
 * Reads a document in its own thread, which is terminated after the deadline. Nothing
 * comes back for a document without readable text, a failure or a timeout.
 */
export function extractDocumentText(
  job: Pick<DocumentJob, 'bytes' | 'mediaType'>,
  deadline = extractionDeadline,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    const { worker: path, cMaps } = locations();
    let worker: Worker;
    try {
      worker = new Worker(path);
    } catch {
      resolve(undefined);
      return;
    }
    const finish = (text?: string) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(text || undefined);
    };
    const timer = setTimeout(finish, deadline);
    worker.onmessage = ({ data }: MessageEvent<string>) => finish(data);
    worker.onerror = () => finish();
    worker.addEventListener('close', () => finish());
    worker.postMessage({ ...job, cMaps } satisfies DocumentJob);
  });
}
