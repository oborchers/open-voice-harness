import { textPage } from '@ovh/core/contracts';
import type { JsonValue, McpResultPage, McpRuntime } from '@ovh/core/contracts';
import { excerptChars, inlineResultBytes, resultPageChars, wholeBytes } from './context-limits';

/** One protocol message. Room for an image at the default 20 MB upload limit in base64. */
export const mcpMessageBytes = 32 * 1048576;
/** Holds at least one whole message, so every accepted result stays readable. */
export const mcpRetainedBytes = 32 * 1048576;

interface SavedResult {
  source: string;
  text: string;
  bytes: number;
}

/** Each workspace session owns its continuations. Reading a page never calls the server. */
export class McpResults {
  private readonly entries = new Map<string, SavedResult>();
  private bytes = 0;
  private readonly inline: number;
  constructor(
    private readonly nonce: McpRuntime['nonce'],
    inline = inlineResultBytes,
  ) {
    this.inline = inline || wholeBytes;
  }

  /** Saved results survive a replaced configuration, which keeps its own limit. */
  adopt(saved: McpResults): void {
    for (const [id, entry] of saved.entries) this.entries.set(id, entry);
    this.bytes = saved.bytes;
  }

  /** A large tool result arrives as its start and end, with the middle readable on request. */
  pack(result: JsonValue, source: string): JsonValue {
    return this.shorten(result, source, this.inline, (id) => this.excerpt(id));
  }

  /** Lists and open state arrive whole, or from their start in pages. */
  packWhole(result: JsonValue, source: string): JsonValue {
    return this.shorten(result, source, wholeBytes, (id) => this.page(id, 0));
  }

  private shorten(
    result: JsonValue,
    source: string,
    limit: number,
    first: (id: string) => McpResultPage & { [key: string]: JsonValue },
  ): JsonValue {
    const text = JSON.stringify(result);
    const bytes = new TextEncoder().encode(text).byteLength;
    if (bytes <= limit) return result;
    const id = this.save({ source, text, bytes });
    return {
      ...first(id),
      ...(result &&
      typeof result === 'object' &&
      !Array.isArray(result) &&
      result['isError'] === true
        ? { isError: true }
        : {}),
    };
  }

  private excerpt(id: string): McpResultPage & { [key: string]: JsonValue } {
    const { text } = this.entries.get(id)!;
    const half = excerptChars / 2;
    if (text.length <= excerptChars) return this.page(id, 0, excerptChars);
    const head = textPage(text, 0, half);
    const tail = textPage(text, text.length - half, half);
    const omitted = tail.start - head.end;
    return {
      resultId: id,
      output: `${head.text}\n[... ${omitted} characters omitted here. Read them with status from offset ${head.end} ...]\n${tail.text}`,
      total: text.length,
      nextOffset: head.end,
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
    size = resultPageChars,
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
