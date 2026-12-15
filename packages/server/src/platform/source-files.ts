import { openSync, closeSync, fstatSync, readFileSync, readSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

/** Read a regular source in full, or reject it when its format has a configured ceiling. */
export function sourceFile(path: string, maxBytes?: number, label = 'Source'): { text: string } {
  const fd = openSync(path, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('Source must be a regular file');
    if (maxBytes === undefined) return { text: readFileSync(fd, 'utf8') };
    if (stat.size > maxBytes) throw new Error(`${label} exceeds ${maxBytes} bytes`);
    const data = Buffer.alloc(maxBytes + 1);
    const length = readSync(fd, data, 0, data.length, 0);
    if (length > maxBytes) throw new Error(`${label} exceeds ${maxBytes} bytes`);
    return { text: data.toString('utf8', 0, length) };
  } finally {
    closeSync(fd);
  }
}
function inside(root: string, path: string): string {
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

export function selectedSkillPath(path: string, resource: string | null): string {
  if (realpathSync(path) !== path)
    throw new Error('The selected skill moved. Reload skills before starting new work.');
  return resource === null ? path : skillResource(path, resource);
}
