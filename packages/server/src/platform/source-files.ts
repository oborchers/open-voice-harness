import { openSync, closeSync, fstatSync, readSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

export const truncationMarker = '\n[truncated: source byte limit]\n';
function bytePrefix(text: string, bytes: number): string {
  return new TextDecoder().decode(new TextEncoder().encode(text).subarray(0, Math.max(0, bytes)), {
    stream: true,
  });
}
export function boundedText(text: string, bytes: number): { text: string; truncated: boolean } {
  const truncated = Buffer.byteLength(text) > bytes;
  return {
    text: truncated
      ? bytePrefix(text, bytes - Buffer.byteLength(truncationMarker)) + truncationMarker
      : text,
    truncated,
  };
}
/** Read a bounded prefix, never an entire arbitrarily large file or a special file. */
export function sourceFile(path: string, bytes: number) {
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('Source must be a regular file');
    const data = Buffer.alloc(Math.min(stat.size, bytes + 1));
    const length = readSync(fd, data, 0, data.length, 0);
    const text = new TextDecoder().decode(data.subarray(0, length), { stream: true });
    if (stat.size > bytes)
      return {
        text: bytePrefix(text, bytes - Buffer.byteLength(truncationMarker)) + truncationMarker,
        truncated: true,
      };
    return { text, truncated: false };
  } finally {
    closeSync(fd);
  }
}
export function inside(root: string, path: string): string {
  const target = realpathSync(path);
  const rel = relative(realpathSync(root), target);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    throw new Error('Source escapes its root');
  return target;
}
export function skillResource(skill: string, resource: string): string {
  if (isAbsolute(resource) || resource.split(/[\\/]/).includes('..'))
    throw new Error('Skill resource must stay inside its directory');
  return inside(dirname(skill), resolve(dirname(skill), resource));
}
