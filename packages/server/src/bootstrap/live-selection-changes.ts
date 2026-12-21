import type {
  Identity,
  LiveAdapter,
  LiveSelectionStatus,
  LiveVoiceSelection,
  ResolvedLive,
  RuntimeConfig,
  SessionId,
} from '@ovh/core/contracts';
import type { LiveRegistry } from './live-registry';

type Profile = RuntimeConfig['profile'];

interface Runtime {
  audio: { callActive: boolean; callState: { ready: boolean } };
  liveProvider(): LiveAdapter;
  liveVoice(): LiveVoiceSelection;
  liveResolved(): ResolvedLive;
}

export function liveVoice(
  adapter: string,
  { connection, transport }: ResolvedLive,
): LiveVoiceSelection {
  return { adapter, transport, ...(connection.model ? { model: connection.model } : {}) };
}

export function matchesVoice(current: LiveVoiceSelection, next: LiveVoiceSelection): boolean {
  return (
    current.adapter === next.adapter &&
    current.model === next.model &&
    current.transport === next.transport
  );
}

export function liveSelectionChanges(
  registry: LiveRegistry,
  runtimeFor: (id: SessionId) => Runtime | undefined,
  identity: Identity,
  /** The provider answered after the save already reported the change as pending. */
  answered: (id: SessionId) => void,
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
  const previousSelection = (profile: Profile) => {
    try {
      return registry.resolveLive(profile).resolved.delegationSelection;
    } catch {
      return undefined;
    }
  };
  return {
    get,
    onSave: (id: SessionId) => async (before: Profile, after: Profile) => {
      const { descriptor, resolved } = registry.resolveLive(after);
      const current = resolved.delegationSelection;
      const previous = previousSelection({
        ...before,
        live: { ...before.live, adapter: descriptor.id },
      });
      if (
        !current ||
        (current.model === previous?.model && current.reasoningEffort === previous.reasoningEffort)
      )
        return get(id);

      const changeId = identity.next('reasoning');
      const next = { ...current, changeId, status: 'next-call' } as const;
      const runtime = activeRuntime(id);
      if (!runtime) return next;
      const adapter = runtime.liveProvider();
      if (
        !runtime.audio.callState.ready ||
        !adapter.updateDelegation ||
        !runtime.liveResolved().delegationUpdate ||
        !matchesVoice(runtime.liveVoice(), liveVoice(descriptor.id, resolved))
      ) {
        statuses.set(adapter, next);
        return next;
      }

      statuses.set(adapter, { ...next, status: 'pending' });
      await adapter.updateDelegation(current, changeId, (status) => {
        const prior = statuses.get(adapter);
        if (prior?.changeId !== status.changeId) return;
        statuses.set(adapter, status);
        if (prior.status !== status.status && activeRuntime(id)) answered(id);
      });
      return statuses.get(adapter);
    },
  };
}

export type LiveSelectionChanges = ReturnType<typeof liveSelectionChanges>;
