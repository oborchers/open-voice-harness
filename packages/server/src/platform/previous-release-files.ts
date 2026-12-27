// TRANSITION CODE for the update from v0.14.0, see bootstrap/previous-release-text.ts.
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';

export function readText(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

/** The names in a folder of the home, none when the folder is missing. */
export function entries(path: string): string[] {
  return existsSync(path) ? readdirSync(path).sort() : [];
}

/**
 * Whether the file and its folder may be written. A link counts as what it points to, so that a
 * file that another program keeps read-only stays as it is.
 */
export function replaceable(path: string): boolean {
  try {
    const target = realpathSync(path);
    accessSync(target, constants.W_OK);
    accessSync(dirname(target), constants.W_OK);
    accessSync(dirname(path), constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** A copy beside the file that replaces no earlier one. */
function keepCopy(path: string, mode: number): string {
  for (let number = 1; ; number++) {
    const copy = join(`${path}.v0.14.0${number > 1 ? `.${number}` : ''}.bak`);
    if (existsSync(copy)) continue;
    writeFileSync(copy, readFileSync(path), { flag: 'wx', mode });
    chmodSync(copy, mode);
    return copy;
  }
}

/**
 * Writes the new text in one step, after keeping a copy of the old file. The rights stay, and a
 * link stays a link: the file it points to gets the new text. Returns the path of the copy.
 */
export function replaceKeepingCopy(path: string, text: string): string {
  const target = realpathSync(path);
  const mode = statSync(target).mode & 0o777;
  const copy = keepCopy(path, mode);
  const temp = `${target}.${randomBytes(8).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, text, { flag: 'wx', mode });
    chmodSync(temp, mode);
    renameSync(temp, target);
  } finally {
    rmSync(temp, { force: true });
  }
  return copy;
}
