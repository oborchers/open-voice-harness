import { realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, sep } from 'node:path';
import {
  InputError,
  type AgentFolderResolution,
  type AgentFolderResolver,
} from '@ovh/core/contracts';
import { absolute } from './runtime';

function directory(path: string): string | undefined {
  try {
    const resolved = realpathSync(path);
    if (statSync(resolved).isDirectory()) return resolved;
  } catch {
    return;
  }
}

/** Match only configured directories, or inspect a path the caller supplied. */
export function agentWorkingFolders(
  configured: string,
  cwd: string,
  trusted: ReadonlySet<string> | undefined,
): AgentFolderResolver {
  return (selection) => {
    if (selection === undefined) {
      const workingFolder = directory(configured) ?? configured;
      return {
        selection: 'resolved',
        workingFolder,
        ...(workingFolder === configured ? {} : { sessionCwd: configured }),
      };
    }
    if (
      isAbsolute(selection) ||
      selection === '.' ||
      selection === '..' ||
      selection.includes('/') ||
      selection.includes(sep)
    ) {
      const path = directory(isAbsolute(selection) ? selection : absolute(selection, cwd));
      if (!path) throw new InputError('The selected working folder is not an existing directory');
      return resolvedFolder(path);
    }

    return namedFolder(selection, [configured, cwd, ...(trusted ?? [])]);
  };
}

function namedFolder(selection: string, known: readonly string[]): AgentFolderResolution {
  const name = selection.toLowerCase();
  const matches = new Set<string>();
  for (const candidate of known) {
    // Missing trust entries can be relative. Do not treat them as lookup roots.
    if (!isAbsolute(candidate) || basename(candidate).toLowerCase() !== name) continue;
    const path = directory(candidate);
    if (path) matches.add(path);
  }
  const [first, second, ...rest] = [...matches].sort();
  if (first && second) return { selection: 'ambiguous', candidates: [first, second, ...rest] };
  if (first) return resolvedFolder(first);
  throw new InputError('No known working folder has that name. Ask for a specific path');
}

function resolvedFolder(workingFolder: string): AgentFolderResolution {
  return { selection: 'resolved', workingFolder };
}
