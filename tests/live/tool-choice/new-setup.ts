/**
 * The model and the settings that a new setup of a provider gets, read from the product. Probes and
 * the release gate measure these, so a new default never leaves them behind.
 */
import { liveAdapterDefinitions } from '@ovh/live';

export function newSetup(provider: string) {
  const definition = liveAdapterDefinitions().find(({ descriptor }) => descriptor.id === provider);
  const model = definition?.descriptor.settings.find(({ key }) => key === 'model')?.default;
  if (typeof model !== 'string' || !definition?.setup)
    throw new Error(`No new setup is defined for ${provider}`);
  return { model, settings: definition.setup.settings };
}
