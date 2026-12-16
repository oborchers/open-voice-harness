import type {
  ModelRoleSettings,
  RuntimeConfig,
  SummaryCredentialSource,
} from '@ovh/core/contracts';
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
  'available' | 'credentialChoices'
>;

/** Read credential availability only. This never lists models or runs inference. */
export function summaryAccess(options: SecretOptions) {
  return async (base: Profile, profile: Profile): Promise<SummaryAccess> => {
    const connection = summaryConnection(profile);
    if (!connection) return { available: false, credentialChoices: [] };
    if (connection.adapter !== 'responses') return { available: true, credentialChoices: [] };
    const current: SummaryCredentialSource = connection.credentialSource ?? 'summary';
    const sources = [...new Set([current, ...summaryCredentialSources(base)])];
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
        available,
        ...(shared.length > 1 ? { sharedWith: shared.filter((other) => other !== source) } : {}),
      });
    }
    return {
      available: credentialChoices.find((choice) => choice.source === current)!.available,
      credentialChoices,
    };
  };
}
