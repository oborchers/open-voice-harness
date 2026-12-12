import { profileKeyEnvironment } from '../platform/provider';
import { browserAssets } from './browser';
import type { Store } from '@ovh/core';
import type { BrowserAuth } from '../ingress/browser-auth';
import { secretSettings } from '../ingress/secret-settings';
import { clock } from '../platform/runtime';
import type { configuration } from './configuration';
import type { RuntimeConfig, SessionId } from '@ovh/core/contracts';
import type { SecretOptions } from '../platform/secrets';
import { secretStore } from '../platform/secrets';
import type { SecretSlot } from '../ingress/secret-settings';

export function secretSlots(profile: RuntimeConfig['profile'], options: SecretOptions) {
  const slots = new Map<string, SecretSlot>();
  const add = (reference: string, name: string, store: string) => {
    slots.set(reference, { name, store, open: () => secretStore(store, options) });
  };
  if (profile.api_key) {
    const split = profile.api_key.indexOf(':');
    add(
      'api_key',
      profile.api_key.slice(split + 1),
      profile.api_key.startsWith('env:') ? 'env' : (profile.secret_store ?? 'bun'),
    );
  } else if (!profile.credentials?.['api_key']) {
    add('api_key', profileKeyEnvironment(profile), 'env');
  }
  for (const [key, ref] of Object.entries(profile.credentials ?? {})) {
    add(`credentials.${key}`, ref.name, ref.store);
  }
  return slots;
}

export function browserPages(
  loaded: ReturnType<typeof configuration>,
  options: Omit<SecretOptions, 'home'> | undefined,
  context: {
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
    slots: secretSlots(loaded.config.values.profile, { home: loaded.home, ...options }),
    ...(context.browserAuth ? { browserAuth: context.browserAuth } : {}),
    now: () => Date.parse(clock.now()),
    audit: (data) => context.store.auditSecret(context.sessionId, data),
  });
  return {
    settings,
    assets: browserAssets(context.browserAuth, context.customAssets),
    ...(context.browserAuth ? { browserAuth: context.browserAuth } : {}),
  };
}
