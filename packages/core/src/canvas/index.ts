import type { FolderEvent } from '../contracts';

export { Canvas } from './canvas';
export type { CanvasPorts, CanvasSubject } from './ports';
export { DocumentMissing, Documents, type PublishedSheet } from './documents';
export { DocumentRecords } from './document-records';

/** The folder events that this domain announces. */
export const canvasEvents = [
  'canvas.changed',
  'canvas.present',
  'document.changed',
] as const satisfies readonly FolderEvent['type'][];
