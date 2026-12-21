import type { JsonValue, ResultImageKeeper, TranscriptAttachment } from './contracts';
import { jsonObject } from './json';

/** The image bytes of one content block, in the shapes of MCP, ACP and Anthropic. */
function imageData(node: JsonValue): string | undefined {
  const block = jsonObject(node);
  if (block['type'] === 'image') {
    const source = jsonObject(block['source']);
    const data = block['data'] ?? (source['type'] === 'base64' ? source['data'] : undefined);
    return typeof data === 'string' && data ? data : undefined;
  }
  if (block['type'] !== 'resource') return;
  const { blob, mimeType } = jsonObject(block['resource']);
  if (typeof blob !== 'string' || !blob) return;
  return typeof mimeType === 'string' && mimeType.startsWith('image/') ? blob : undefined;
}

function collect(node: JsonValue, found: Set<string>): void {
  if (!node || typeof node !== 'object') return;
  const data = imageData(node);
  if (data !== undefined) found.add(data);
  else for (const child of Object.values(node)) collect(child, found);
}

function replace(node: JsonValue, notes: ReadonlyMap<string, string>): JsonValue {
  if (typeof node === 'string') return notes.get(node) ?? node;
  if (!node || typeof node !== 'object') return node;
  const data = imageData(node);
  // The marker keeps a note apart from text that the tool itself returned.
  if (data !== undefined) return { type: 'text', text: notes.get(data)!, resultImage: true };
  if (Array.isArray(node)) return node.map((child) => replace(child, notes));
  return Object.fromEntries(
    Object.entries(node).map(([key, child]) => [key, replace(child, notes)]),
  );
}

function note({ problem, mediaType, reference }: TranscriptAttachment): string {
  if (problem) return problem;
  return `Image (${mediaType}) shown to the user in this conversation: ${reference}. The image data is not included.`;
}

/**
 * Replaces the image data in a tool or agent result with a short note, so it never reaches
 * a model, the history or a journal. Each distinct image goes to the keeper once, and
 * bare copies of the same data are replaced too.
 */
export function extractResultImages(value: JsonValue, keep: ResultImageKeeper) {
  const found = new Set<string>();
  collect(value, found);
  if (!found.size) return { value, attachments: [] };
  const kept = [...found].map((data) => [data, keep(data)] as const);
  const notes = new Map(kept.map(([data, attachment]) => [data, note(attachment)]));
  return { value: replace(value, notes), attachments: kept.map(([, attachment]) => attachment) };
}
