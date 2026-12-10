import { Store, Tokens } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import { FakeLive } from '@ovh/live';
import { FakeAgent } from '@ovh/agents';
import { EmptyTools } from '@ovh/tools';
import openapi from '../../../../schemas/openapi.json';
import { openDatabase } from '../platform/database';
import { clock, digest, environment, identity, newToken } from '../platform/runtime';
import { listen } from '../platform/listener';
import { api } from '../ingress/api';
import { allowedOrigins, bindPolicy } from '../ingress/security';
import { configuration } from './configuration';
import type { LaunchOptions } from './configuration';

export { trust, configuration } from './configuration';
export type { LaunchOptions } from './configuration';
export function start(options: LaunchOptions) {
  const loaded = configuration(options);
  bindPolicy(loaded.config.values);
  const db = openDatabase(loaded.statePath);
  const store = new Store(db, clock, identity);
  const tokens = new Tokens(db, digest);
  const auth = loaded.config.values.auth;
  const token = auth?.token_env ? environment(auth.token_env) : undefined;
  if (auth?.token_env && !token) {
    store.close();
    throw new Error('Configured token environment variable is missing');
  }
  if (token) tokens.register(token, 'configured');
  const session = store.resume(loaded.cwd, options.fresh);
  store.prune();
  const live = new FakeLive();
  const agent = new FakeAgent(parseId('agt', identity.next('agt')));
  const tools = new EmptyTools();
  const host = loaded.config.values.server.host;
  const port = loaded.config.values.server.port;
  const origins = new Set<string>();
  const handler = api({
    store,
    tokens,
    config: loaded.config,
    sessionId: session.id,
    origins,
    openapi,
  });
  const listener = listen(host, port, handler);
  allowedOrigins(host, listener.port!, loaded.config.values.server?.public_url).forEach((origin) =>
    origins.add(origin),
  );
  return {
    url: listener.url.toString(),
    store,
    live,
    agent,
    tools,
    config: loaded.config,
    close() {
      void listener.stop(true);
      live.close();
      agent.close();
      store.close();
    },
  };
}
export function createToken(options: LaunchOptions, sender: string): string {
  const loaded = configuration(options);
  const db = openDatabase(loaded.statePath);
  const store = new Store(db, clock, identity);
  const token = newToken();
  try {
    new Tokens(db, digest).register(token, sender);
    return token;
  } finally {
    store.close();
  }
}
