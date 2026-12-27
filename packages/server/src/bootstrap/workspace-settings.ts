import { parseConfig } from '@ovh/core';
import type { ConfigLayer } from '@ovh/core/contracts';
import { digest, writeLayer } from '../platform/runtime';
import { readOwnLayer } from './previous-release-text';

export type BrowserGroups = {
  live?: unknown;
  earcons?: unknown;
  callLimits?: unknown;
  skills?: unknown;
};
export type ImportedLayers = { global?: ConfigLayer; unlock?: ConfigLayer; project?: ConfigLayer };

export interface WorkspaceSettings {
  version: 1;
  plan: string;
  source: string;
  requiresTrust: boolean;
  layers: ImportedLayers;
  browser: BrowserGroups;
}

export function workspaceSettingsPath(home: string, cwd: string): string {
  return `${home}/state/workspaces/${digest.hash(cwd)}.toml`;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readWorkspaceSettings(
  path: string,
  warn?: (message: string) => void,
): WorkspaceSettings | undefined {
  try {
    const raw = readOwnLayer(path, 'workspace', warn);
    if (raw === undefined) return;
    if (
      !object(raw) ||
      raw['version'] !== 1 ||
      typeof raw['plan'] !== 'string' ||
      typeof raw['source'] !== 'string' ||
      typeof raw['requiresTrust'] !== 'boolean' ||
      !object(raw['layers']) ||
      !object(raw['browser'])
    )
      throw new Error('Invalid settings');
    const { global, unlock, project } = raw['layers'];
    return {
      version: 1,
      plan: raw['plan'],
      source: raw['source'],
      requiresTrust: raw['requiresTrust'],
      layers: {
        ...(global === undefined ? {} : { global: parseConfig(global) }),
        ...(unlock === undefined ? {} : { unlock: parseConfig(unlock) }),
        ...(project === undefined ? {} : { project: parseConfig(project) }),
      },
      browser: raw['browser'],
    };
  } catch (error) {
    throw new Error(
      'Could not read the imported working folder settings. Inspect the file or run ovh migrate restore.',
      { cause: error },
    );
  }
}

// Re-read before saving so editing sounds or tools cannot replace the other group.
export function updateWorkspaceSettings(
  path: string,
  update: (settings: WorkspaceSettings) => void,
): void {
  const settings = readWorkspaceSettings(path);
  if (!settings) throw new Error('The imported working folder settings are missing');
  update(settings);
  writeLayer(path, settings);
}
