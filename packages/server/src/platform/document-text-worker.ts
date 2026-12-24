import { parseDocument } from './document-parse';
import type { DocumentJob } from './document-parse';

declare const self: Worker;

export function serveDocumentText(
  port: Pick<Worker, 'onmessage' | 'postMessage'>,
  onMainThread = Bun.isMainThread,
): void {
  // Only a worker thread answers messages. The main thread merely loads this module.
  if (onMainThread) return;
  port.onmessage = async ({ data }: MessageEvent<DocumentJob>) => {
    port.postMessage(await parseDocument(data));
  };
}

serveDocumentText(self);
