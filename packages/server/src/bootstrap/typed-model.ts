import { InputError } from '@ovh/core/contracts';
import { sdkModelProvider } from '@ovh/agents';
import type { RuntimeConfig, ModelProvider } from '@ovh/core/contracts';
import { dispatcherAccess } from '../platform/model';
import { dispatcherSecrets } from './secrets';
import type { SecretOptions } from '../platform/secrets';

export function typedModel(
  profile: RuntimeConfig['profile'],
  secrets: SecretOptions,
): ModelProvider {
  const config = profile.dispatcher;
  if (!config) throw new InputError('Text model inference requires profile.dispatcher');
  return sdkModelProvider({
    config,
    ...dispatcherAccess(config, dispatcherSecrets(profile, secrets).resolve),
  });
}
