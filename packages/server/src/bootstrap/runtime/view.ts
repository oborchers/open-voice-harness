import type { Store } from '@ovh/core';
import { InputError } from '@ovh/core/contracts';
import type { ApiOptions } from '../../ingress/api';
import type { runtimeListeners } from '../listeners';
import type { activateRuntime } from './assembly';
import type { runtimeApi } from './runtime-api';
import type { serverApi } from './server-api';

export function runtimeView(options: {
  active: () => ReturnType<typeof activateRuntime> | undefined;
  listener: ReturnType<typeof runtimeListeners>;
  store: Store;
  apiOptions: () => ApiOptions;
  releases: ReturnType<typeof serverApi>['releases'];
  close: () => void;
}) {
  const { active, listener, store, apiOptions, releases, close } = options;
  const runtime = () => {
    const current = active();
    if (!current) throw new InputError('Live setup required');
    return current;
  };
  const current = () => runtime().runtimes.current();
  return {
    url: listener.url,
    apiUrl: listener.apiUrl,
    setupIssue: () => apiOptions().setup?.issue(),
    releases,
    store,
    get live() {
      return current().liveProvider();
    },
    get tools() {
      return current().tools;
    },
    get sources() {
      return current().services.ruleState.sources();
    },
    get mcp() {
      return current().services.mcp;
    },
    get config() {
      return apiOptions().config;
    },
    get agents() {
      return current().agentControl.agents;
    },
    get inputs() {
      return current().agentControl.inputs;
    },
    get attention() {
      return current().agentControl.attention;
    },
    get messages() {
      return current().agentControl.messages;
    },
    event: (...args: Parameters<ReturnType<typeof runtimeApi>['agentEvents']>) =>
      runtime().apiOptions.agentEvents(...args),
    close,
  };
}
