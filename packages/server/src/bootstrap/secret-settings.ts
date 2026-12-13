import type { LiveRegistry } from './live-registry';
import { dispatcherSecrets, liveSecrets, searchSecrets, summarySecrets } from './secrets';
import { browserAssets } from './browser';
import type { Store } from '@ovh/core';
import type { BrowserAuth } from '../ingress/browser-auth';
import { secretSettings } from '../ingress/secret-settings';
import { clock } from '../platform/runtime';
import { setupSecretName } from './setup';
import type { configuration } from './configuration';
import type { RuntimeConfig, SessionId } from '@ovh/core/contracts';
import type { SecretOptions } from '../platform/secrets';
import type { SecretSlot } from '../ingress/secret-settings';

export function secretSlots(
  profile: RuntimeConfig['profile'],
  options: SecretOptions,
  registry: LiveRegistry,
) {
  const bindings = [
    ...registry.definitions.map(({ descriptor }) => liveSecrets(profile, descriptor, options)),
    dispatcherSecrets(profile, options),
    summarySecrets(profile, options),
    searchSecrets(profile, options),
  ];
  return new Map<string, SecretSlot>(bindings.flatMap(({ entries }) => [...entries]));
}

export function browserPages(
  loaded: ReturnType<typeof configuration>,
  options: Omit<SecretOptions, 'home'> | undefined,
  context: {
    registry: LiveRegistry;
    origins: Set<string>;
    store: Store;
    sessionId: SessionId;
    browserAuth: BrowserAuth | undefined;
    customAssets?: (request: Request) => Response | undefined;
  },
) {
  const settings = secretSettings({
    config: loaded.config.values,
    origins: context.origins,
    slots: secretSlots(
      loaded.config.values.profile,
      { home: loaded.home, ...options },
      context.registry,
    ),
    ...(context.browserAuth ? { browserAuth: context.browserAuth } : {}),
    localNames: new Set(
      context.registry.definitions
        .filter(({ setup }) => setup !== undefined)
        .map(({ descriptor }) => setupSecretName(loaded.home, descriptor.id)),
    ),
    now: () => Date.parse(clock.now()),
    audit: (data) => context.store.auditSecret(context.sessionId, data),
  });
  return {
    settings,
    assets: browserAssets(context.browserAuth, context.customAssets),
    ...(context.browserAuth ? { browserAuth: context.browserAuth } : {}),
  };
}
