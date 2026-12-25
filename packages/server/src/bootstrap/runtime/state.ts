import { Tokens, BrowserSessions } from '@ovh/core';
import { rememberDiagnosticSecret } from '../../platform/diagnostic-secrets';
import { digest, environment, identity } from '../../platform/runtime';
import { scheduler } from '../../platform/provider';
import type { configuration } from '../configuration';
import { eventRetention } from '../retention';
import { openState } from '../tokens';
import { attachmentFiles } from './owned-runtime';

export function runtimeState(loaded: ReturnType<typeof configuration>, fresh?: boolean) {
  const files = attachmentFiles(loaded);
  const { db, store } = openState(loaded.statePath, {
    fileKind: (session, id) => files.kind(session, id),
    removeFile: (session, id) => files.discard(session, id),
  });
  const tokens = new Tokens(db, digest, identity);
  const auth = loaded.config.values.auth;
  const token = auth?.token_env ? environment(auth.token_env) : undefined;
  if (auth?.token_env && !token) {
    store.close();
    throw new Error('Configured token environment variable is missing');
  }
  try {
    rememberDiagnosticSecret(token);
    tokens.configure(token);
  } catch (error) {
    store.close();
    throw error;
  }
  for (const recovered of store.typed.recover())
    store.recordEvent(recovered.session, 'conversation.message', recovered.message);
  const session = store.resume(loaded.cwd, fresh);
  store.voice.recover(session.id);
  const retention = eventRetention(store, scheduler);
  return {
    db,
    store,
    tokens,
    session,
    retention,
    browserSessions: new BrowserSessions(db, digest),
  };
}
