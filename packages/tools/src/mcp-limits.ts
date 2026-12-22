import { textPage } from '@ovh/core/contracts';
import type { JsonValue, McpResultPage, McpRuntime } from '@ovh/core/contracts';

/** One protocol message. Room for an image at the default 20 MB upload limit in base64. */
export const mcpMessageBytes = 32 * 1048576;
/** Everything that enters a model's context stays there, so larger results enter as an excerpt. */
const inlineBytes = 16384;
const excerptChars = 4000;
/** Catalog lists, named descriptions and open task state arrive whole up to this size. */
export const catalogBytes = 65536;
/** Holds at least one whole message, so every accepted result stays readable. */
export const mcpRetainedBytes = 32 * 1048576;
const pageChars = 16000;

interface SavedResult {
  source: string;
  text: string;
  bytes: number;
}

/** Each workspace session owns its continuations. Reading a page never calls the server. */
export class McpResults {
  private readonly entries = new Map<string, SavedResult>();
  private bytes = 0;
  constructor(private readonly nonce: McpRuntime['nonce']) {}

  copy(): McpResults {
    const copy = new McpResults(this.nonce);
    for (const [id, entry] of this.entries) copy.entries.set(id, entry);
    copy.bytes = this.bytes;
    return copy;
  }

  pack(result: JsonValue, source: string, inline = inlineBytes): JsonValue {
    const text = JSON.stringify(result);
    const bytes = new TextEncoder().encode(text).byteLength;
    if (bytes <= inline) return result;
    const id = this.save({ source, text, bytes });
    return {
      ...this.page(id, 0, inline === inlineBytes ? excerptChars : pageChars),
      ...(result &&
      typeof result === 'object' &&
      !Array.isArray(result) &&
      result['isError'] === true
        ? { isError: true }
        : {}),
    };
  }

  /** The same content keeps its ID, so a repeated read stays recognizable. */
  private save(saved: SavedResult): string {
    for (const [id, entry] of this.entries)
      if (entry.source === saved.source && entry.text === saved.text) return id;
    if (saved.bytes > mcpRetainedBytes) throw new Error('MCP result storage capacity');
    for (const [id, entry] of this.entries) {
      if (this.bytes + saved.bytes <= mcpRetainedBytes) break;
      this.entries.delete(id);
      this.bytes -= entry.bytes;
    }
    const id = this.nonce();
    this.entries.set(id, saved);
    this.bytes += saved.bytes;
    return id;
  }

  source(id: string): string {
    return this.entries.get(id)?.source ?? 'mcp:result';
  }

  page(
    id: string,
    offset: number,
    size = pageChars,
  ): McpResultPage & { [key: string]: JsonValue } {
    const entry = this.entries.get(id);
    if (!entry) throw new Error('MCP result expired or is outside this session');
    const { end, text } = textPage(entry.text, offset, size);
    this.entries.delete(id);
    this.entries.set(id, entry);
    return {
      resultId: id,
      output: text,
      total: entry.text.length,
      nextOffset: end < entry.text.length ? end : null,
    };
  }

  resolve(value: JsonValue): JsonValue {
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      typeof value['resultId'] !== 'string'
    )
      return value;
    const entry = this.entries.get(value['resultId']);
    return entry ? (JSON.parse(entry.text) as JsonValue) : value;
  }

  close(): void {
    this.entries.clear();
    this.bytes = 0;
  }
}

/** The execution port returns protocol-independent JSON to external agent adapters. */
export function mcpValue(result: JsonValue): JsonValue {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  if (result['isError'] === true) return { ...result, status: 'failed' };
  if (result['structuredContent'] !== undefined) return result['structuredContent'];
  const content = result['content'];
  if (Array.isArray(content) && content.length === 1) {
    const item = content[0];
    if (
      item &&
      typeof item === 'object' &&
      !Array.isArray(item) &&
      typeof item['text'] === 'string'
    ) {
      try {
        return JSON.parse(item['text']) as JsonValue;
      } catch {
        return item['text'];
      }
    }
  }
  return result;
}
