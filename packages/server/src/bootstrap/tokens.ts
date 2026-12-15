import { diagnosticSecrets } from '../platform/diagnostic-secrets';
import { initializeSchema, runtimeSchemaVersion, Store, Tokens } from '@ovh/core';
import { openRuntimeDatabase } from '../platform/database';
import { logRuntimeFailure } from '../platform/process-diagnostics';
import { clock, digest, identity, newToken } from '../platform/runtime';
import { configuration, type LaunchOptions } from './configuration';

const schema = { version: runtimeSchemaVersion, initialize: initializeSchema };

export function openState(path: string) {
  try {
    return openRuntimeDatabase(path, schema, (db) => ({
      db,
      store: new Store(db, clock, identity, {
        digest,
        scrub: diagnosticSecrets,
        logFailure: logRuntimeFailure,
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

export function createToken(
  options: LaunchOptions,
  sender: string,
  agentSubmit = false,
  transcriptVerify = false,
): string {
  const token = newToken();
  withTokens(options, (tokens) => tokens.register(token, sender, agentSubmit, transcriptVerify));
  return token;
}

export function listTokens(options: LaunchOptions): ReturnType<Tokens['list']> {
  return withTokens(options, (tokens) => tokens.list());
}

export function revokeToken(options: LaunchOptions, id: string): void {
  withTokens(options, (tokens) => tokens.revoke(id));
}

export function setTokenTranscriptVerify(
  options: LaunchOptions,
  id: string,
  enabled: boolean,
): void {
  withTokens(options, (tokens) => tokens.setTranscriptVerify(id, enabled));
}

export function rotateToken(options: LaunchOptions, id: string): string {
  const token = newToken();
  withTokens(options, (tokens) => tokens.rotate(id, token));
  return token;
}
