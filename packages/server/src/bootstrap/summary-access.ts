import type {
  ModelRoleSettings,
  RuntimeConfig,
  SummaryCredentialSource,
} from '@ovh/core/contracts';
import {
  hasResponsesChoices,
  modelProviderLabel,
  summaryCredentialAdapter,
  summaryProvider,
  summaryTextConfig,
} from '@ovh/live';
import type { SecretSlot } from '../ingress/provider-credentials';
import { sharedUses } from '../ingress/provider-credentials';
import type { SecretOptions } from '../platform/secrets';
import { summarySecrets } from './secrets';
import {
  summaryConnection,
  summaryCredentialSources,
  summaryWithSource,
} from './summary-connection';

type Profile = RuntimeConfig['profile'];
export type SummaryAccess = Pick<
  NonNullable<ModelRoleSettings['summaryEnablement']>,
  'available' | 'credentialChoices' | 'problem'
>;

/** Read credential availability only. This never lists models or runs inference. */
export function summaryAccess(options: SecretOptions) {
  return async (base: Profile, profile: Profile): Promise<SummaryAccess> => {
    const connection = summaryConnection(profile);
    if (!connection) return { available: false, credentialChoices: [] };
    const current: SummaryCredentialSource | undefined =
      connection.adapter === 'responses' ? (connection.credentialSource ?? 'summary') : undefined;
    const sources = [
      ...new Set([...(current ? [current] : []), ...summaryCredentialSources(base)]),
    ];
    const credentialChoices = await readCredentialChoices(base, profile, sources, options);
    if (connection.adapter !== 'responses') return { available: true, credentialChoices };
    const credentialReady = credentialChoices.find(
      (choice) => choice.source === current,
    )!.available;
    const modelReady = Boolean(summaryTextConfig(connection));
    return {
      available: credentialReady && modelReady,
      ...(credentialReady && !modelReady
        ? {
            problem:
              'The saved summary model needs verified context and token prices. Choose a supported summary model or restore its configured evidence.',
          }
        : {}),
      credentialChoices,
    };
  };
}

async function readCredentialChoices(
  base: Profile,
  profile: Profile,
  sources: SummaryCredentialSource[],
  options: SecretOptions,
) {
  const slots = new Map<string, SecretSlot>();
  const bindings = new Map(
    sources.map((source) => {
      const bound = summarySecrets(summaryWithSource(profile, source, base), options);
      const slot = bound.entries.get('summary.api_key');
      if (slot) slots.set(source, slot);
      return [source, bound] as const;
    }),
  );
  const seen = new Set<string>();
  const credentialChoices: NonNullable<SummaryAccess['credentialChoices']> = [];
  for (const source of sources) {
    if (seen.has(source)) continue;
    const slot = slots.get(source);
    const shared = slot ? (sharedUses(slots, slot) as SummaryCredentialSource[]) : [source];
    for (const other of shared) seen.add(other);
    let available = false;
    try {
      await bindings.get(source)!.resolve('api_key')();
      available = true;
    } catch {
      /* Missing references remain inspectable and selectable while disabled. */
    }
    credentialChoices.push({
      source,
      label: credentialLabel(profile, source, shared),
      available,
      ...(shared.length > 1 ? { sharedWith: shared.filter((other) => other !== source) } : {}),
    });
  }
  return credentialChoices;
}

function credentialLabel(
  profile: Profile,
  source: SummaryCredentialSource,
  shared: SummaryCredentialSource[],
): string {
  const provider = modelProviderLabel(summaryProvider);
  const names = { summary: 'configured summary', dispatcher: 'text', voice: 'voice' };
  if (shared.length > 1)
    return `Shared ${provider} connection (${shared
      .filter((value) => value !== 'summary')
      .map((value) => names[value])
      .join(' + ')})`;
  if (source === 'voice')
    return `Existing ${summaryCredentialAdapter(profile)?.label ?? provider} voice connection`;
  return source === 'summary'
    ? `Configured ${provider} summary connection`
    : `Existing ${provider} text connection`;
}

export function textTitleCredentialAvailable(profile: Profile, access: SummaryAccess): boolean {
  const dispatcher = profile.dispatcher;
  if (!dispatcher || !hasResponsesChoices(dispatcher)) return true;
  return Boolean(
    access.credentialChoices?.some(
      (choice) =>
        choice.available &&
        (choice.source === 'dispatcher' || choice.sharedWith?.includes('dispatcher')),
    ),
  );
}
