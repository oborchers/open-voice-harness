import type { FolderEvent } from '../contracts';

/** The folder events that this domain announces. */
export const canvasEvents = [
  'canvas.changed',
  'canvas.present',
] as const satisfies readonly FolderEvent['type'][];
