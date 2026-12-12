import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { textPage } from '@ovh/core/contracts';
import type { JsonValue } from '@ovh/core/contracts';

interface SavedResult {
  path: string;
  bytes: number;
  expires: number;
  metadata: { [key: string]: JsonValue };
}
/** Each runtime owns one store. Result IDs never resolve in another session's store. */
export class HttpResults {
  private readonly entries = new Map<string, SavedResult>();
  private bytes = 0;
  private directory: string | undefined;
  constructor(
    private readonly options: {
      root: string;
      capacity: number;
      pageChars: number;
      ttlMs?: number;
      now?: () => number;
    },
  ) {}
  private now(): number {
    return this.options.now?.() ?? Date.now();
  }
  private remove(id: string, entry: SavedResult): void {
    unlinkSync(entry.path);
    this.entries.delete(id);
    this.bytes -= entry.bytes;
  }
  private expire(): void {
    const now = this.now();
    for (const [id, entry] of this.entries) if (entry.expires <= now) this.remove(id, entry);
  }
  save(text: string, metadata: { [key: string]: JsonValue }): JsonValue {
    const bytes = Buffer.byteLength(text);
    if (bytes > this.options.capacity) throw new Error('HTTP result storage capacity exceeded');
    this.expire();
    for (const [id, entry] of this.entries) {
      if (this.bytes + bytes <= this.options.capacity) break;
      this.remove(id, entry);
    }
    if (!this.directory) {
      mkdirSync(this.options.root, { recursive: true, mode: 0o700 });
      this.directory = mkdtempSync(join(this.options.root, 'http-results-'));
    }
    const id = crypto.randomUUID();
    const path = join(this.directory, id);
    writeFileSync(path, text, { mode: 0o600, flag: 'wx' });
    this.entries.set(id, {
      path,
      bytes,
      expires: this.now() + (this.options.ttlMs ?? 3600000),
      metadata,
    });
    this.bytes += bytes;
    return this.page(id, 0);
  }
  page(id: string, offset: number, length = this.options.pageChars): JsonValue {
    this.expire();
    const entry = this.entries.get(id);
    if (!entry)
      throw new Error(
        'HTTP result not found in this session (expired or evicted results cannot be read)',
      );
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 1)
      throw new Error('Invalid HTTP result page');
    const text = readFileSync(entry.path, 'utf8');
    const page = textPage(text, offset, Math.min(length, this.options.pageChars));
    const nextOffset = page.end < text.length ? page.end : null;
    this.entries.delete(id);
    this.entries.set(id, entry);
    return {
      ...entry.metadata,
      resultId: id,
      output: page.text,
      outputTruncated: nextOffset !== null,
      total: text.length,
      nextOffset,
      expiresAt: new Date(entry.expires).toISOString(),
    };
  }
  close(): void {
    if (this.directory) rmSync(this.directory, { recursive: true, force: true });
    this.directory = undefined;
    this.entries.clear();
    this.bytes = 0;
  }
}
