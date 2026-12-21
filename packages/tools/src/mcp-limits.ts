import { textPage } from '@ovh/core/contracts';
import type { JsonValue, McpResultPage, McpRuntime } from '@ovh/core/contracts';

/** One protocol message. Room for an image at the default 20 MB upload limit in base64. */
export const mcpMessageBytes = 32 * 1048576;
const inlineBytes = 65536;
/** Holds at least one whole message, so every accepted result stays readable. */
export const mcpRetainedBytes = mcpMessageBytes;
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

  pack(result: JsonValue, source: string): JsonValue {
    const text = JSON.stringify(result);
    const bytes = new TextEncoder().encode(text).byteLength;
    if (bytes <= inlineBytes) return result;
    if (bytes > mcpRetainedBytes) throw new Error('MCP result storage capacity');
    for (const [id, entry] of this.entries) {
      if (this.bytes + bytes <= mcpRetainedBytes) break;
      this.entries.delete(id);
      this.bytes -= entry.bytes;
    }
    const id = this.nonce();
    this.entries.set(id, { source, text, bytes });
    this.bytes += bytes;
    return {
      ...this.page(id, 0),
      ...(result &&
      typeof result === 'object' &&
      !Array.isArray(result) &&
      result['isError'] === true
        ? { isError: true }
        : {}),
    };
  }

  source(id: string): string {
    return this.entries.get(id)?.source ?? 'mcp:result';
  }

  page(id: string, offset: number): McpResultPage & { [key: string]: JsonValue } {
    const entry = this.entries.get(id);
    if (!entry) throw new Error('MCP result expired or is outside this session');
    const { end, text } = textPage(entry.text, offset, pageChars);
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
