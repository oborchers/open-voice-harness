import { parseDocument } from './document-parse';
import type { DocumentJob } from './document-parse';

declare const self: Worker;

export function serveDocumentText(port: Pick<Worker, 'onmessage' | 'postMessage'>): void {
  port.onmessage = async ({ data }: MessageEvent<DocumentJob>) => {
    port.postMessage(await parseDocument(data));
  };
}

if (!Bun.isMainThread) serveDocumentText(self);
