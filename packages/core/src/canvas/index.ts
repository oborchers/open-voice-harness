import type { FolderEvent } from '../contracts';

export { Canvas } from './canvas';
export type { CanvasCaller, CanvasPorts, CanvasSubject } from './ports';

/** The folder events that this domain announces. */
export const canvasEvents = [
  'canvas.changed',
  'canvas.present',
] as const satisfies readonly FolderEvent['type'][];
