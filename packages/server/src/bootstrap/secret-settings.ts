import { agentKeyList } from './agent-key-list';
import { agentKeys, type AgentKeys } from './agent-keys';
import { summariesEnabled } from './summary-connection';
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
  ResolvedLive,
  RuntimeConfig,
  SessionId,
} from '@ovh/core/contracts';
import type { SecretOptions } from '../platform/secrets';
import type { CheckRecords, ProviderUse, SecretSlot } from '../ingress/provider-credentials';
import { providerChecks } from '../platform/provider-credentials';
import { checkedProviderModels } from './model-check';
import { SetupFailure } from '../ingress/setup';
import { titleCredentialReference } from './title-model';
import { searchChoices, summaryProvider } from '@ovh/live';
import type { RuntimePorts } from './conversation-runtime';

type AccessPorts = Pick<RuntimePorts, 'liveModelGet' | 'textModel' | 'dispatcherModel'>;

function summaryCredentialListed(profile: RuntimeConfig['profile']): boolean {
  const summary = profile.summary;
  if (summary?.adapter !== 'responses') return false;
  return (
    !summary.credentialSource ||
    summary.credentialSource === 'summary' ||
    Boolean(summary.api_key) ||
    summariesEnabled(profile) ||
    profile.conversation_title_model === 'summary'
  );
}

export function secretSlots(
  profile: RuntimeConfig['profile'],
  options: SecretOptions,
  registry: LiveRegistry,
) {
  const bindings = [
    ...registry.definitions.map(({ descriptor }) => liveSecrets(profile, descriptor, options)),
    dispatcherSecrets(profile, options),
    ...(summaryCredentialListed(profile) ? [summarySecrets(profile, options)] : []),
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

function liveUse(
  slot: string,
  resolved: ResolvedLive | undefined,
  context: { selected: boolean; hasTextModel: boolean },
): string {
  const uses = [context.selected ? 'Voice (selected)' : 'Voice'];
  if (resolved?.delegationCredentialSlot === slot) uses.push('integrated reasoning');
  if (!context.hasTextModel && resolved?.textModel?.credentialSlot === slot)
    uses.push('text chat with or without attachments');
  return uses.join(', ');
}

function resolvedProvider(profile: RuntimeConfig['profile'], registry: LiveRegistry) {
  try {
    return registry.resolveLive(profile).resolved;
  } catch {
    // A broken voice configuration still needs a repairable credential view.
    return undefined;
  }
}

function liveUses(
  profile: RuntimeConfig['profile'],
  options: SecretOptions,
  definition: RegisteredLiveAdapter,
  selection: { resolved: ResolvedLive | undefined; ports: AccessPorts },
): [string, ProviderUse][] {
  const { descriptor, setup } = definition;
  const { separate } = liveSecrets(profile, descriptor, options);
  const selected = profile.live.adapter === descriptor.id;
  const hasTextModel = Boolean(
    profile.dispatcher || selection.ports.textModel || selection.ports.dispatcherModel,
  );
  return descriptor.secrets.map(({ slot, label }) => {
    const reference = `live.${descriptor.id}.${slot}`;
    const local = profile.live.adapter && separate.get(reference);
    const checksKey = slot === 'api_key' && setup && typeof definition.listModels === 'function';
    return [
      reference,
      {
        provider: descriptor.label,
        use: liveUse(slot, selected ? selection.resolved : undefined, { selected, hasTextModel }),
        slot: label,
        ...(local ? { local } : {}),
        ...(checksKey
          ? { keyUrl: setup.keyUrl, check: catalogCheck(definition, selection.ports.liveModelGet) }
          : {}),
      },
    ];
  });
}

function providerSnapshot(
  profile: RuntimeConfig['profile'],
  options: SecretOptions,
  registry: LiveRegistry,
  { ports, keys }: { ports: AccessPorts; keys: AgentKeys },
) {
  const agentKeyRows = agentKeyList(profile, keys);
  const slots = new Map([...secretSlots(profile, options, registry), ...agentKeyRows.slots]);
  const resolved = resolvedProvider(profile, registry);
  const uses = new Map(
    registry.definitions.flatMap((definition) =>
      liveUses(profile, options, definition, { resolved, ports }),
    ),
  );
  const { dispatcher, tools } = profile;
  const search = tools?.search;
  if (dispatcher)
    uses.set('dispatcher.api_key', {
      provider: dispatcher.adapter,
      use: resolved?.needsDispatcher ? 'Call reasoning and text chat' : 'Text chat',
      slot: 'API key',
    });
  if (summaryCredentialListed(profile))
    uses.set('summary.api_key', {
      provider: summaryProvider,
      use: summariesEnabled(profile) ? 'Summaries' : 'Summaries (off)',
      slot: 'API key',
    });
  if (search && slots.has(`search.${search.provider}.api_key`))
    uses.set(`search.${search.provider}.api_key`, {
      provider: searchChoices.find(({ id }) => id === search.provider)?.label ?? search.provider,
      use: 'Web search',
      slot: 'API key',
    });
  const title = titleCredentialReference(profile);
  const titleUse = title && slots.has(title) ? uses.get(title) : undefined;
  if (titleUse) titleUse.use += ', conversation titles';
  for (const [reference, use] of agentKeyRows.uses) uses.set(reference, use);
  return { slots, uses, custom: agentKeyRows.custom };
}

/** A check changes the list only when its result differs from the stored one. */
function announcedChecks(checks: CheckRecords, announce: () => void): CheckRecords {
  return {
    read: (target, key) => checks.read(target, key),
    save(target, key, verdict) {
      const prior = checks.read(target, key);
      checks.save(target, key, verdict);
      if (prior !== verdict) announce();
    },
  };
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
    ports: AccessPorts;
  },
) {
  const announce = () =>
    context.store.recordEvent(context.sessionId, 'config.changed', { fields: ['secrets'] });
  const settings = secretSettings({
    config: loaded.config.values,
    origins: context.origins,
    snapshot: () => {
      const secrets = workspaceSecrets(loaded, options);
      const profile = () => loaded.config.values.profile;
      return providerSnapshot(profile(), secrets, context.registry, {
        ports: context.ports,
        keys: agentKeys(loaded.home, profile, secrets),
      });
    },
    evidence: announcedChecks(providerChecks(loaded.home), announce),
    ...(context.browserAuth ? { browserAuth: context.browserAuth } : {}),
    localNames: new Set(
      context.registry.definitions
        .filter(({ setup }) => setup !== undefined)
        .map(({ descriptor }) => setupSecretName(loaded.home, descriptor.id)),
    ),
    now: () => Date.parse(clock.now()),
    audit: (data, changed) => {
      context.store.auditSecret(context.sessionId, data);
      if (changed) announce();
    },
  });
  return {
    settings,
    assets: browserAssets(context.browserAuth, context.customAssets),
    ...(context.browserAuth ? { browserAuth: context.browserAuth } : {}),
  };
}
