import type {
  Identity,
  LiveAdapter,
  LiveSelectionStatus,
  RuntimeConfig,
  SessionId,
} from '@ovh/core/contracts';
import type { LiveRegistry } from './live-registry';

type Profile = RuntimeConfig['profile'];

interface Runtime {
  audio: { callActive: boolean };
  liveProvider(): LiveAdapter;
  liveAdapterId(): string;
}

export function liveSelectionChanges(
  registry: LiveRegistry,
  runtimeFor: (id: SessionId) => Runtime | undefined,
  identity: Identity,
) {
  const statuses = new WeakMap<LiveAdapter, LiveSelectionStatus>();
  const activeRuntime = (id: SessionId) => {
    const runtime = runtimeFor(id);
    return runtime?.audio.callActive ? runtime : undefined;
  };
  const get = (id: SessionId) => {
    const adapter = activeRuntime(id)?.liveProvider();
    return adapter && statuses.get(adapter);
  };
  const selection = (profile: Profile) => {
    try {
      return registry.resolveLive(profile).resolved.delegationSelection;
    } catch {
      return undefined;
    }
  };

  return {
    get,
    onSave: (id: SessionId) => async (before: Profile, after: Profile) => {
      const current = selection(after);
      const previous = selection(before);
      if (
        !current ||
        (current.model === previous?.model && current.reasoningEffort === previous.reasoningEffort)
      )
        return get(id);

      const changeId = identity.next('reasoning');
      const next = { ...current, changeId, status: 'next-call' } as const;
      const runtime = activeRuntime(id);
      if (!runtime || runtime.liveAdapterId() !== after.live.adapter) return next;
      const adapter = runtime.liveProvider();
      if (!adapter.updateDelegation) {
        statuses.set(adapter, next);
        return next;
      }

      statuses.set(adapter, { ...next, status: 'pending' });
      await adapter.updateDelegation(current, changeId, (status) => {
        if (statuses.get(adapter)?.changeId === status.changeId) statuses.set(adapter, status);
      });
      return statuses.get(adapter);
    },
  };
}

export type LiveSelectionChanges = ReturnType<typeof liveSelectionChanges>;
