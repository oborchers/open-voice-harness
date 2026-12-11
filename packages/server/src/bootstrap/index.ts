import { Store, Tokens } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { LiveSocketFactory, SearchBackend } from '@ovh/core/contracts';
import { FakeAgent } from '@ovh/agents';
import { toolServices } from './tools';
import { ToolDispatcher } from './tool-dispatcher';
import openapi from '../../../../schemas/openapi.json';
import { openDatabase } from '../platform/database';
import { clock, digest, environment, identity, newToken } from '../platform/runtime';
import { listen } from '../platform/listener';
import { api, rejection } from '../ingress/api';
import { allowedOrigins, bindPolicy } from '../ingress/security';
import { configuration } from './configuration';
import type { LaunchOptions } from './configuration';
import { liveAdapter, voiceRelay } from './voice';
import { webAsset } from '../platform/assets';

export { trust, configuration } from './configuration';
export type { LaunchOptions } from './configuration';
export function start(
  options: LaunchOptions,
  ports: {
    liveSockets?: LiveSocketFactory;
    searchBackends?: ReadonlyMap<string, SearchBackend>;
  } = {},
) {
  const loaded = configuration(options);
  bindPolicy(loaded.config.values);
  const live = liveAdapter(loaded.config.values, ports.liveSockets);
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
  store.voice.recover(session.id);
  store.prune();
  const services = toolServices(store, session.id, loaded, ports.searchBackends);
  const { tools } = services;
  const dispatcher = new ToolDispatcher({
    store,
    sessionId: session.id,
    live,
    tools,
    identity,
    now: () => clock.now(),
    stop: () => {
      tools.cancel();
      services.runtime.stop();
    },
  });
  const audio = voiceRelay(store, session.id, loaded.config.values, live, {
    definitions: () => tools.definitions(),
    hostedTools: services.hostedTools,
  });
  const agent = new FakeAgent(parseId('agt', identity.next('agt')));
  const host = loaded.config.values.server.host;
  const port = loaded.config.values.server.port;
  const origins = new Set<string>();
  const apiOptions = {
    store,
    tokens,
    config: loaded.config,
    sessionId: session.id,
    origins,
    openapi,
    assets: webAsset,
  };
  const handler = api(apiOptions);
  const listener = listen(host, port, handler, {
    relay: audio,
    authorize: (request) => rejection(request, apiOptions),
  });
  allowedOrigins(host, listener.port!, loaded.config.values.server?.public_url).forEach((origin) =>
    origins.add(origin),
  );
  return {
    url: listener.url.toString(),
    store,
    live,
    agent,
    tools,
    sources: services.sources,
    config: loaded.config,
    close() {
      void listener.stop(true);
      dispatcher.close();
      audio.close();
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
