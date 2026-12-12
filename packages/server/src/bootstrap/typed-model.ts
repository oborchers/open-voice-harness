import { sdkModelProvider } from '@ovh/agents';
import type { RuntimeConfig, ModelProvider } from '@ovh/core/contracts';
import { modelAccess } from '../platform/model';
import { profileSecrets } from './secrets';
import type { SecretOptions } from '../platform/secrets';

/** Text and voice use the same configured backend, without opening a voice session. */
export function typedModel(
  profile: RuntimeConfig['profile'],
  secrets: SecretOptions,
): ModelProvider {
  if (profile.live.dispatcher) {
    const config = profile.live.dispatcher;
    return sdkModelProvider({ config, ...modelAccess(config, secrets) });
  }
  const model = profile.dispatcher_model;
  if (!model) throw new Error('Text messages require dispatcher_model or live.dispatcher');
  const access = modelAccess({ adapter: 'openai', model, api_key: 'env:OPENAI_API_KEY' }, secrets);
  return sdkModelProvider({
    config: { adapter: 'openai', model },
    http: access.http,
    // DR-1249 (Profil, Schlüssel-Slots, Einstellungen und generische Oberfläche des Open Voice
    // Harness auf den Adaptervertrag umstellen) gives the dispatcher its own slot.
    key: profile.live.adapter === 'gemini-live' ? access.key : profileSecrets(profile, secrets).key,
  });
}
