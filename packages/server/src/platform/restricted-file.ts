import {
  lstatSync,
  mkdirSync,
  openSync,
  closeSync,
  writeFileSync,
  renameSync,
  readFileSync,
  unlinkSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';

function supported(): void {
  if (process.platform === 'win32') throw new Error('Restricted file ACL unsupported on Windows');
}
function verify(path: string, directory: boolean): void {
  const stat = lstatSync(path);
  if (
    stat.isSymbolicLink() ||
    (directory ? !stat.isDirectory() : !stat.isFile()) ||
    stat.uid !== process.getuid!() ||
    (stat.mode & 0o777) !== (directory ? 0o700 : 0o600)
  )
    throw new Error('Restricted file owner or permissions invalid');
}
function optionalVerify(path: string, directory: boolean): boolean {
  try {
    verify(path, directory);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
export function readRestrictedFile(path: string): string | undefined {
  supported();
  if (!optionalVerify(dirname(path), true) || !optionalVerify(path, false)) return;
  return readFileSync(path, 'utf8');
}
export function createRestrictedFile(path: string, value: string): void {
  supported();
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  verify(directory, true);
  optionalVerify(path, false);
  const temporary = `${path}.${randomBytes(12).toString('hex')}.tmp`;
  const fd = openSync(temporary, 'wx', 0o600);
  try {
    writeFileSync(fd, value);
  } finally {
    closeSync(fd);
  }
  try {
    renameSync(temporary, path);
  } catch (error) {
    unlinkSync(temporary);
    throw error;
  }
}
