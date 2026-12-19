import type { LiveModelCatalogPorts, RegisteredLiveAdapter } from '@ovh/core/contracts';
import { SetupFailure } from '../ingress/setup';
import { LiveCatalogError, liveCatalogGet } from '../platform/provider';

type CatalogGet = LiveModelCatalogPorts['get'];

async function providerModels(
  definition: RegisteredLiveAdapter,
  key: string,
  get?: CatalogGet,
): Promise<string[]> {
  const signal = AbortSignal.timeout(8000);
  return definition.listModels!({
    secret: () => () => key,
    get: (url, auth) => {
      signal.throwIfAborted();
      return get ? get(url, auth) : liveCatalogGet(url, auth, signal, definition.setup?.invalidKey);
    },
  });
}

export function checkedProviderModels(
  key: string,
  definition: RegisteredLiveAdapter,
  get?: CatalogGet,
): Promise<string[]> {
  return providerModels(definition, key, get).catch((error: unknown) => {
    if (error instanceof LiveCatalogError) {
      if (error.status === 401 || error.invalidKey)
        throw new SetupFailure('invalid_key', 422, 'The provider rejected the API key');
      if (error.status === 403)
        throw new SetupFailure(
          'model_list_forbidden',
          422,
          'The API key cannot list provider models',
        );
    }
    throw new SetupFailure('provider_unavailable', 502, 'The provider model list is unavailable');
  });
}

export async function validateLiveModel(
  key: string,
  definition: RegisteredLiveAdapter,
  model: string,
  get?: CatalogGet,
): Promise<void> {
  const models = await checkedProviderModels(key, definition, get);
  requireListedModel(models, definition, model);
}

export async function providerReachable(definition: RegisteredLiveAdapter): Promise<boolean> {
  try {
    await providerModels(definition, '');
    return true;
  } catch (error) {
    return error instanceof LiveCatalogError && error.status >= 400 && error.status < 500;
  }
}

function requireListedModel(models: string[], definition: RegisteredLiveAdapter, model: string) {
  if (!models.includes(model))
    throw new SetupFailure(
      'live_model_unavailable',
      422,
      definition.descriptor.id === 'gpt-live' && model === 'gpt-live-1.2'
        ? 'The provider did not list GPT-Live 1.2. Select GPT-Live 1.1 in Live settings.'
        : 'The provider did not list the configured Live model',
    );
}

export async function initialLiveModel(
  key: string,
  definition: RegisteredLiveAdapter,
  selection: { model: string; explicit: boolean },
  get?: CatalogGet,
): Promise<{ model: string; warning?: string }> {
  const models = await checkedProviderModels(key, definition, get);
  if (
    !selection.explicit &&
    definition.descriptor.id === 'gpt-live' &&
    selection.model === 'gpt-live-1.2' &&
    !models.includes(selection.model) &&
    models.includes('gpt-live-1.1')
  )
    return {
      model: 'gpt-live-1.1',
      warning:
        'Your account does not list GPT-Live 1.2. Using GPT-Live 1.1; you can change this in Settings.',
    };
  requireListedModel(models, definition, selection.model);
  return { model: selection.model };
}
