import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  readdirSync,
} from 'node:fs';
import { join } from 'node:path';
import { parseId } from '@ovh/core/contracts';
import type { AttachmentId } from '@ovh/core/contracts';

export interface BasisFile {
  id: AttachmentId;
  name: string;
  mediaType: string;
  size: number;
  /** The sender who uploaded it, which alone reads it beside the user. `user` for a dropped one. */
  principal: string;
  sender: string;
  /** Where a file that the user dropped belongs. */
  topic?: string | undefined;
  area?: string | undefined;
}

/** When each unused file or sheet was first found so, by ID. */
type Unused = Record<string, string>;

/**
 * Files of a working folder that belong to no conversation: what a decision or a sheet rests on, and
 * what the user dropped on the canvas. Only generated IDs enter paths.
 */
export class BasisFiles {
  constructor(private readonly root: string) {}
  private path(id: AttachmentId): string {
    return join(this.root, parseId('upl', id));
  }
  /** The metadata appears last and whole, so a file that has it is complete. */
  keep(file: BasisFile, bytes: Uint8Array): void {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const path = this.path(file.id);
    writeFileSync(path, bytes, { mode: 0o600 });
    this.replace(`${path}.json`, file);
  }
  get(id: AttachmentId): BasisFile | undefined {
    const path = `${this.path(id)}.json`;
    if (!existsSync(path)) return;
    return JSON.parse(readFileSync(path, 'utf8')) as BasisFile;
  }
  read(id: AttachmentId): { file: BasisFile; bytes: Uint8Array } | undefined {
    const file = this.get(id);
    return file && { file, bytes: readFileSync(this.path(id)) };
  }
  remove(id: AttachmentId): void {
    const path = this.path(id);
    rmSync(`${path}.json`, { force: true });
    rmSync(path, { force: true });
  }
  ids(): AttachmentId[] {
    if (!existsSync(this.root)) return [];
    return readdirSync(this.root).flatMap((name) =>
      name.startsWith('upl_') && name.endsWith('.json')
        ? [parseId('upl', name.slice(0, -'.json'.length))]
        : [],
    );
  }
  unused(): Unused {
    const path = join(this.root, 'unused.json');
    return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Unused) : {};
  }
  saveUnused(value: Unused): void {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    this.replace(join(this.root, 'unused.json'), value);
  }
  private replace(path: string, value: unknown): void {
    writeFileSync(`${path}.tmp`, JSON.stringify(value), { mode: 0o600 });
    renameSync(`${path}.tmp`, path);
  }
}
