import type { ModelConfig, ModelHttp, SlotResolver } from '@ovh/core/contracts';
import { secretStore, validateSecretName } from './secrets';
import type { SecretOptions } from './secrets';

// The inference controller owns the deadline, including slow response headers.
const endpointAdapter = 'openai-compatible';
const modelHttp: ModelHttp = (url, init) => fetch(url, { ...init, timeout: false });

/** No environment fallback inside SDK adapters, even when the local endpoint is unauthenticated. */
export function modelAccess(
  config: ModelConfig,
  options: SecretOptions,
): {
  http: ModelHttp;
  key: () => Promise<string | undefined>;
} {
  const reference = config.api_key;
  const selector = config.secret_store ?? 'bun';
  return {
    http: modelHttp,
    async key() {
      if (reference === undefined) {
        if (config.adapter === endpointAdapter) return undefined;
        throw new Error('Model credential reference required');
      }
      const match = /^(secret|env):(.+)$/.exec(reference);
      if (!match) throw new Error('Invalid model credential reference');
      const [, kind, name] = match;
      validateSecretName(name!);
      try {
        const value = await secretStore(kind === 'env' ? 'env' : selector, options).get(name!);
        if (!value) throw new Error('Missing credential');
        return value;
      } catch {
        throw new Error(`Model credential unavailable: ${reference}`);
      }
    },
  };
}

export function dispatcherAccess(config: ModelConfig, secret: SlotResolver) {
  return {
    http: modelHttp,
    async key() {
      if (config.api_key === undefined && config.adapter === endpointAdapter) return undefined;
      return secret('api_key')();
    },
  };
}
