import { sdkModelProvider } from '@ovh/agents';
import type { RuntimeConfig, ModelProvider } from '@ovh/core/contracts';
import { modelAccess } from '../platform/model';
import type { SecretOptions } from '../platform/secrets';
import { profileSecrets } from './secrets';

/** Text and voice use the same configured backend, without opening a voice session. */
export function typedModel(
  profile: RuntimeConfig['profile'],
  secrets: SecretOptions,
): ModelProvider {
  if (profile.live?.dispatcher) {
    const config = profile.live.dispatcher;
    return sdkModelProvider({ config, ...modelAccess(config, secrets) });
  }
  const model = profile.dispatcher_model ?? profile.backend_model;
  if (!model)
    throw new Error('Text messages require dispatcher_model, backend_model or live.dispatcher');
  return sdkModelProvider({
    config: { adapter: 'openai', model },
    http: modelAccess({ adapter: 'openai', model }, secrets).http,
    key: profileSecrets(profile, secrets).key,
  });
}
