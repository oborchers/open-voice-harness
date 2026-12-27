// TRANSITION CODE for the update from v0.14.0, see previous-release-text.ts.
import {
  entries,
  readText,
  replaceable,
  replaceKeepingCopy,
} from '../platform/previous-release-files';
import { configuration, configurationFiles, configuredProfile } from './configuration';
import { profilePath, unlockPath, type LaunchOptions } from './configuration';
import { updatedText, type OwnFile, type Updated } from './previous-release-text';
import { settingsPath } from './settings/storage';
import { workspaceSettingsPath } from './workspace-settings';

interface Found extends Updated {
  path: string;
  /** This start reads the file. */
  used: boolean;
}

/** Every file that OVH wrote in this home, whichever profile and working folder it serves. */
function ownFiles(home: string): [string, OwnFile][] {
  const profiles = entries(`${home}/profiles`).flatMap((name): [string, OwnFile][] => [
    [profilePath(home, name), 'profile'],
    [unlockPath(home, name), 'unlock'],
  ]);
  const state = (folder: string, kind: OwnFile) =>
    entries(`${home}/state/${folder}`)
      .filter((name) => name.endsWith('.toml'))
      .map((name): [string, OwnFile] => [`${home}/state/${folder}/${name}`, kind]);
  return [...profiles, ...state('settings', 'saved'), ...state('workspaces', 'workspace')];
}

function usedFiles(options: LaunchOptions, home: string, cwd: string): Set<string> {
  const files = configurationFiles(options);
  const workspace = workspaceSettingsPath(home, cwd);
  if (options.profile === undefined && readText(workspace) !== undefined)
    return new Set([workspace]);
  const name = configuredProfile(options, files);
  return new Set([profilePath(home, name), unlockPath(home, name), settingsPath(home, cwd, name)]);
}

function oldFiles(options: LaunchOptions): Found[] {
  const { home, cwd } = configurationFiles(options);
  const used = usedFiles(options, home, cwd);
  return ownFiles(home).flatMap(([path, kind]) => {
    const source = readableText(path, used.has(path));
    if (source === undefined) return [];
    const updated = updatedText(source, kind);
    return updated.places.length ? [{ path, used: used.has(path), ...updated }] : [];
  });
}

/**
 * An unreadable file stays as it is. Where this start reads it, the loader decides what that means,
 * as it did before.
 */
function readableText(path: string, used: boolean): string | undefined {
  try {
    return readText(path);
  } catch {
    if (!used) console.warn(`${path} cannot be read, so it stays as it is.`);
  }
}

/** Why a file stays as it is, or nothing when OVH can rewrite it. */
function obstacle({ path, places, stuck }: Found): string | undefined {
  if (stuck)
    return `${path} has old lines in a form that OVH cannot change safely: ${places.join(', ')}. Change them yourself.`;
  if (!replaceable(path))
    return `${path} cannot be written. Make it writable, or change these lines yourself: ${places.join(', ')}.`;
}

/** A file with client delegation stays as it is, so that no limit of it goes unnoticed. */
const limitsCalls = ({ text }: Found) => /^[ \t]*delegation[ \t]*=[ \t]*["']client["']/m.test(text);

/**
 * Rewrites, once, the lines that OVH itself wrote before this release, and keeps a copy of each
 * file. A start that would fail anyway changes nothing. A file that only another profile or
 * working folder reads never stops this start.
 */
export function updatePreviousReleaseFiles(options: LaunchOptions): void {
  const found = oldFiles(options);
  if (!found.length) return;
  const blocked = found.filter((file) => file.used).flatMap((file) => obstacle(file) ?? []);
  if (blocked.length) throw new Error(blocked.join('\n'));
  configuration(options);
  for (const file of found) {
    if (limitsCalls(file)) continue;
    const reason = obstacle(file);
    if (reason) console.warn(reason);
    else {
      const copy = replaceKeepingCopy(file.path, file.text);
      console.warn(`Rewrote lines of v0.14.0 in ${file.path}. The old file is kept as ${copy}.`);
    }
  }
}
