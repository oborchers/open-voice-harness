import { messageAccessPreview } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import { readDatabase } from '../platform/database';
import { configuration, type LaunchOptions } from './configuration';
import { openState } from './tokens';

export function previewMessageAccess(options: LaunchOptions) {
  const { config, cwd, statePath } = configuration(options);
  const preview = readDatabase(statePath, messageAccessPreview);
  return {
    folder: cwd,
    auth: config.values.auth.mode,
    listener: config.values.server.api_scope,
    remoteOAuth: config.values.auth.remote_oauth?.enabled ?? false,
    mode: preview?.mode ?? 'restricted',
    migrationPending: preview?.migrationPending ?? false,
    clients: (preview?.clients ?? []).map(({ principal, name, previousAccess, target }) => ({
      principal,
      name,
      target,
      transition:
        target?.folder === cwd ? 'conversation' : previousAccess ? 'previous-routing' : 'task-only',
      restricted: target?.folder === cwd ? 'conversation' : 'task-only',
    })),
  };
}

export function setMessageAccessMode(options: LaunchOptions, mode: 'transition' | 'restricted') {
  const { store } = openState(configuration(options).statePath);
  try {
    store.messageAccess.setMode(mode);
  } finally {
    store.close();
  }
}

export function setMessageAccess(
  options: LaunchOptions,
  principal: string,
  conversation: string | null,
): void {
  const { cwd, statePath } = configuration(options);
  const { store } = openState(statePath);
  try {
    store.transaction(() => {
      const target = conversation && store.conversations.get(cwd, parseId('conv', conversation));
      store.messageAccess.set(principal, target ? target.sessionId : null);
    });
  } finally {
    store.close();
  }
}
