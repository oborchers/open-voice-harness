import type { JsonValue, ResultImageKeeper, TranscriptAttachment } from './contracts';
import { jsonObject } from './json';

/** The fields of a content block. An object with more carries data of its own. */
const blockFields = new Set(['type', 'data', 'source', 'resource', 'mimeType', 'uri']);
const extras = new Set(['annotations', '_meta']);
const contentBlock = (node: { [key: string]: JsonValue }) =>
  Object.keys(node).every((key) => blockFields.has(key) || extras.has(key));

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
  for (const child of Object.values(node)) collect(child, found);
}

/** The note that stands in for a text, if the text is known image data. */
export type ImageNotes = (text: string) => string | undefined;

function replace(node: JsonValue, note: ImageNotes): JsonValue {
  if (typeof node === 'string') return note(node) ?? node;
  if (!node || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map((child) => replace(child, note));
  const data = imageData(node);
  // The marker keeps a note apart from text that the tool itself returned.
  if (data !== undefined && contentBlock(node))
    return { type: 'text', text: note(data)!, resultImage: true };
  return Object.fromEntries(
    Object.entries(node).map(([key, child]) => [key, replace(child, note)]),
  );
}

export function imageNote({ problem, mediaType, reference }: TranscriptAttachment): string {
  if (problem) return problem;
  return `Image (${mediaType}) shown to the user in this conversation: ${reference}. The image data is not included.`;
}

/**
 * Replaces the image data in a tool or agent result with a short note, so it never reaches
 * a model, the history or a journal. Each distinct image goes to the keeper once. Bare
 * copies of the same data are replaced too, as are those of earlier images known to `recall`.
 */
export function extractResultImages(
  value: JsonValue,
  keep: ResultImageKeeper,
  recall?: ImageNotes,
) {
  const found = new Set<string>();
  collect(value, found);
  if (!found.size && !recall) return { value, attachments: [] };
  const kept = [...found].map((data) => [data, keep(data)] as const);
  const notes = new Map(kept.map(([data, attachment]) => [data, imageNote(attachment)]));
  const note: ImageNotes = (text) => notes.get(text) ?? recall?.(text);
  return { value: replace(value, note), attachments: kept.map(([, attachment]) => attachment) };
}
