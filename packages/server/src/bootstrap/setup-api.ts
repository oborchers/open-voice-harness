import type { SessionId } from '@ovh/core/contracts';
import type { Store, Tokens } from '@ovh/core';
import type { ApiOptions } from '../ingress/api';
import type { BrowserAuth } from '../ingress/browser-auth';
import type { SetupControl } from '../ingress/setup';
import type { RuntimePorts } from './conversation-runtime';
import { watchToken } from '../platform/runtime';
import openapi from '../../../../schemas/openapi.json';
import type { configuration } from './configuration';
import type { LiveRegistry } from './live-registry';
import { browserPages } from './secret-settings';

export function setupApi(
  loaded: ReturnType<typeof configuration>,
  state: { store: Store; tokens: Tokens; session: { id: SessionId } },
  context: {
    origins: Set<string>;
    setup: SetupControl;
    registry: LiveRegistry;
    browserAuth: BrowserAuth | undefined;
  },
  ports: RuntimePorts,
): ApiOptions {
  const { store, tokens, session } = state;
  const { registry, origins, browserAuth, setup } = context;
  return {
    setup,
    setupOnly: true,
    access: loaded.config.values.server.api_scope === 'local' ? 'browser' : 'shared',
    store,
    tokens,
    watchToken,
    config: loaded.config,
    sessionId: session.id,
    origins,
    openapi,
    ...browserPages(loaded, ports.secrets, {
      registry,
      origins,
      store,
      sessionId: session.id,
      browserAuth,
      catalogGet: ports.liveModelGet,
    }),
  };
}
