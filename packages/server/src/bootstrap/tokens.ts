import { diagnosticSecrets } from '../platform/diagnostic-secrets';
import {
  initializeSchema,
  oldestSchemaVersion,
  runtimeSchemaVersion,
  Store,
  Tokens,
} from '@ovh/core';
import { openRuntimeDatabase } from '../platform/database';
import { memoryRecallIndex } from '../platform/recall-index';
import { logRuntimeFailure } from '../platform/process-diagnostics';
import { clock, digest, identity, newToken } from '../platform/runtime';
import { configuration, type LaunchOptions } from './configuration';

const schema = {
  version: runtimeSchemaVersion,
  oldest: oldestSchemaVersion,
  initialize: initializeSchema,
};

type FilePorts = Pick<ConstructorParameters<typeof Store>[3], 'fileKind' | 'removeFile'>;

export function openState(path: string, files: FilePorts = {}) {
  try {
    return openRuntimeDatabase(path, schema, (db) => ({
      db,
      store: new Store(db, clock, identity, {
        digest,
        scrub: diagnosticSecrets,
        logFailure: logRuntimeFailure,
        recallIndex: memoryRecallIndex,
        ...files,
      }),
    }));
  } catch (error) {
    const reason = (error as Error).message;
    throw new Error(`Cannot open runtime state at ${path}: ${reason}`, { cause: error });
  }
}

function withTokens<T>(options: LaunchOptions, run: (tokens: Tokens) => T): T {
  const { db, store } = openState(configuration(options).statePath);
  try {
    return run(new Tokens(db, digest, identity));
  } finally {
    store.close();
  }
}

export function createToken(options: LaunchOptions, sender: string, agentSubmit = false): string {
  const token = newToken();
  withTokens(options, (tokens) => tokens.register(token, sender, agentSubmit));
  return token;
}

export function listTokens(options: LaunchOptions): ReturnType<Tokens['list']> {
  return withTokens(options, (tokens) => tokens.list());
}

export function revokeToken(options: LaunchOptions, id: string): void {
  withTokens(options, (tokens) => tokens.revoke(id));
}

export function rotateToken(options: LaunchOptions, id: string): string {
  const token = newToken();
  withTokens(options, (tokens) => tokens.rotate(id, token));
  return token;
}
