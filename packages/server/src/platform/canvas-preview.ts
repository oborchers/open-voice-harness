import type { CanvasPreview } from '@ovh/core/contracts';
import { readLayer, writeLayer } from './runtime';

/*
 * The one switch of the canvas preview. Every canvas surface hangs here: routes and tools by the
 * two lists below, events and voice context by asking `enabled()`. Off, none of them exists.
 * Stored canvas data stays.
 */
const routes = /^\/(?:canvas|v1\/(?:canvas|decisions|documents|sessions))(?:\/|$)/;
const tools: ReadonlySet<string> = new Set([
  'canvas',
  'decision_put',
  'decision_read',
  'decision_report',
  'document_put',
  'document_finish',
  'session_report',
]);

/** What a caller of a canvas route or tool gets while the preview is off. */
export const canvasOff = { code: 'canvas_off', error: 'Canvas preview is off' } as const;

function saved(path: string): boolean {
  try {
    const layer = readLayer(path);
    return !!layer && typeof layer === 'object' && 'enabled' in layer && layer.enabled === true;
  } catch {
    // An unreadable file leaves the preview off, like a fresh installation.
    return false;
  }
}

/** One per server, for every working folder and profile reload. */
export function canvasPreview(home: string) {
  const path = `${home}/state/canvas-preview.toml`;
  let enabled = saved(path);
  return {
    enabled: () => enabled,
    get: (): CanvasPreview => ({ enabled }),
    set(value: CanvasPreview): CanvasPreview {
      if (value.enabled !== enabled) {
        writeLayer(path, value);
        enabled = value.enabled;
      }
      return { enabled };
    },
    offers: (tool: string) => enabled || !tools.has(tool),
    rejection(request: Request): Response | undefined {
      if (!enabled && routes.test(new URL(request.url).pathname))
        return Response.json(canvasOff, { status: 404 });
    },
  };
}

export type CanvasGate = ReturnType<typeof canvasPreview>;
