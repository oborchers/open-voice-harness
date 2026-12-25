import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  realpathSync,
  existsSync,
  statSync,
  openSync,
  readSync,
  closeSync,
  renameSync,
  unlinkSync,
} from 'node:fs';
import { dirname, resolve, relative, isAbsolute } from 'node:path';
import { randomBytes } from 'node:crypto';
import type { JsonValue } from '@ovh/core/contracts';
import { searchFiles } from './tool-search';

export function argumentsObject(input: JsonValue): { [key: string]: JsonValue } {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('Expected object');
  return input;
}
export function stringArgument(input: JsonValue, key: string): string {
  const value = argumentsObject(input)[key];
  if (typeof value !== 'string') throw new Error(`Expected string: ${key}`);
  return value;
}
export function filePath(path: string, cwd: string, root?: string): string {
  const full = resolve(cwd, path);
  if (root) {
    let ancestor = full;
    while (!existsSync(ancestor)) ancestor = dirname(ancestor);
    const physical = resolve(realpathSync(ancestor), relative(ancestor, full));
    const difference = relative(realpathSync(resolve(cwd, root)), physical);
    if (difference === '..' || difference.startsWith('../') || isAbsolute(difference))
      throw new Error('Path is outside configured file root');
  }
  return existsSync(full) ? realpathSync(full) : full;
}
function atomicWrite(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, text, { mode: existsSync(path) ? statSync(path).mode : 0o600 });
    renameSync(temp, path);
  } finally {
    if (existsSync(temp)) unlinkSync(temp);
  }
}
function readPart(path: string, input: JsonValue, bytes: number): JsonValue {
  const args = argumentsObject(input);
  const offset = typeof args['offset'] === 'number' ? args['offset'] : 0;
  const limit = typeof args['limit'] === 'number' ? Math.min(args['limit'], bytes) : bytes;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1)
    throw new Error('Invalid read range');
  const handle = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(limit);
    const length = readSync(handle, buffer, 0, limit, offset);
    const more = statSync(path).size > offset + length;
    return {
      path,
      text: buffer.subarray(0, length).toString('utf8'),
      offset,
      nextOffset: offset + length,
      truncated: more,
    };
  } finally {
    closeSync(handle);
  }
}
export class ToolFiles {
  constructor(
    private readonly cwd: string,
    private readonly bytes: number,
    private readonly root?: string,
  ) {}
  file(name: string, input: JsonValue): JsonValue {
    const path = filePath(stringArgument(input, 'path'), this.cwd, this.root);
    if (name === 'read') return readPart(path, input, this.bytes);
    if (name === 'write') atomicWrite(path, stringArgument(input, 'text'));
    else {
      if (statSync(path).size > 1048576) throw new Error('Edit file exceeds one MiB; use bash');
      const original = readFileSync(path, 'utf8');
      const old = stringArgument(input, 'old');
      if (!old || original.split(old).length !== 2)
        throw new Error('Edit requires one exact match');
      atomicWrite(
        path,
        original.replace(old, () => stringArgument(input, 'replacement')),
      );
    }
    return { path, written: true };
  }
  search(name: string, input: JsonValue): JsonValue {
    const pattern =
      name === 'glob'
        ? stringArgument(input, 'pattern')
        : argumentsObject(input)['glob'] === undefined
          ? '**/*'
          : stringArgument(input, 'glob');
    const regex = name === 'grep' ? new RegExp(stringArgument(input, 'pattern'), 'u') : undefined;
    return searchFiles({
      cwd: this.cwd,
      pattern,
      regex,
      bytes: this.bytes,
      path: (value) => filePath(value, this.cwd, this.root),
    });
  }
}
