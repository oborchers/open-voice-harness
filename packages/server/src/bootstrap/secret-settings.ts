import type { LiveRegistry } from './live-registry';
import {
  dispatcherSecrets,
  liveSecrets,
  searchSecrets,
  summarySecrets,
  workspaceSecrets,
} from './secrets';
import { browserAssets } from './browser';
import type { Store } from '@ovh/core';
import type { BrowserAuth } from '../ingress/browser-auth';
import { secretSettings } from '../ingress/secret-settings';
import { clock } from '../platform/runtime';
import { setupSecretName } from './setup';
import type { configuration } from './configuration';
import type {
  LiveModelCatalogPorts,
  RegisteredLiveAdapter,
  RuntimeConfig,
  SessionId,
} from '@ovh/core/contracts';
import type { SecretOptions } from '../platform/secrets';
import type { ProviderUse, SecretSlot } from '../ingress/provider-credentials';
import { providerChecks } from '../platform/provider-credentials';
import { checkedProviderModels } from './model-check';
import { SetupFailure } from '../ingress/setup';
import { searchChoices, summaryProvider } from '@ovh/live';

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

function catalogCheck(
  definition: RegisteredLiveAdapter,
  get: LiveModelCatalogPorts['get'] | undefined,
): NonNullable<ProviderUse['check']> {
  return async (key) => {
    try {
      await checkedProviderModels(key, definition, get);
      return 'verified';
    } catch (error) {
      if (error instanceof SetupFailure) {
        if (error.code === 'invalid_key') return 'rejected';
        if (error.code === 'model_list_forbidden') return 'forbidden';
      }
      return 'inconclusive';
    }
  };
}

function liveUses(
  profile: RuntimeConfig['profile'],
  options: SecretOptions,
  definition: RegisteredLiveAdapter,
  get: LiveModelCatalogPorts['get'] | undefined,
): [string, ProviderUse][] {
  const { descriptor, setup } = definition;
  const { separate } = liveSecrets(profile, descriptor, options);
  return descriptor.secrets.map(({ slot, label }) => {
    const reference = `live.${descriptor.id}.${slot}`;
    const local = profile.live.adapter && separate.get(reference);
    const checksKey = slot === 'api_key' && setup && typeof definition.listModels === 'function';
    return [
      reference,
      {
        provider: descriptor.label,
        use: profile.live.adapter === descriptor.id ? 'Voice (selected)' : 'Voice',
        slot: label,
        ...(local ? { local } : {}),
        ...(checksKey ? { keyUrl: setup.keyUrl, check: catalogCheck(definition, get) } : {}),
      },
    ];
  });
}

function providerSnapshot(
  profile: RuntimeConfig['profile'],
  options: SecretOptions,
  registry: LiveRegistry,
  get: LiveModelCatalogPorts['get'] | undefined,
) {
  const slots = secretSlots(profile, options, registry);
  const uses = new Map(
    registry.definitions.flatMap((definition) => liveUses(profile, options, definition, get)),
  );
  const { dispatcher, summary, tools } = profile;
  const search = tools?.search;
  if (dispatcher)
    uses.set('dispatcher.api_key', {
      provider: dispatcher.adapter,
      use: 'Reasoning and text',
      slot: 'API key',
    });
  if (summary?.adapter === 'responses')
    uses.set('summary.api_key', { provider: summaryProvider, use: 'Summaries', slot: 'API key' });
  if (search && slots.has(`search.${search.provider}.api_key`))
    uses.set(`search.${search.provider}.api_key`, {
      provider: searchChoices.find(({ id }) => id === search.provider)?.label ?? search.provider,
      use: 'Web search',
      slot: 'API key',
    });
  return { slots, uses };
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
    catalogGet?: LiveModelCatalogPorts['get'] | undefined;
  },
) {
  const settings = secretSettings({
    config: loaded.config.values,
    origins: context.origins,
    snapshot: () =>
      providerSnapshot(
        loaded.config.values.profile,
        workspaceSecrets(loaded, options),
        context.registry,
        context.catalogGet,
      ),
    evidence: providerChecks(loaded.home),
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
