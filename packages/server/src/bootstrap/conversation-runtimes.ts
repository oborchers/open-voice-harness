import type { Store } from '@ovh/core';
import type { AudioRelay, ClientLink, SessionId } from '@ovh/core/contracts';
import type { VoiceRelay } from '../ingress/audio';

interface OwnedRuntime {
  audio: VoiceRelay;
  activate(): void;
  prepareCall?(): void;
  close(deleted?: boolean): void;
}
/** Background work owns its runtime until the last task and question have finished. */
export function conversationRuntimes<T extends OwnedRuntime>(options: {
  store: Store;
  folder: string;
  initial: SessionId;
  create(id: SessionId): T;
}) {
  let selected = options.initial;
  let closed = false,
    queued = false;
  const runtimes = new Map<SessionId, T>();
  const reservations = new Map<T, number>();
  runtimes.set(selected, options.create(selected));
  const current = () => runtimes.get(selected)!;
  const reap = () => {
    for (const [id, runtime] of runtimes) {
      if (id === selected || reservations.has(runtime)) continue;
      const snapshot = options.store.snapshot(id);
      if (snapshot.tasks.length || snapshot.requests.length || options.store.typed.pending(id))
        continue;
      runtimes.delete(id);
      runtime.close();
    }
  };
  const deferReap = () => {
    if (queued || closed) return;
    queued = true;
    void Promise.resolve().then(() => {
      queued = false;
      if (!closed) reap();
    });
  };
  const unsubscribe = options.store.subscribe(deferReap);
  const load = (id: SessionId) => {
    let runtime = runtimes.get(id);
    if (!runtime) {
      runtime = options.create(id);
      runtimes.set(id, runtime);
    }
    deferReap();
    return runtime;
  };
  const relay = routedRelay(current, () => {
    closed = true;
    unsubscribe();
    for (const runtime of runtimes.values()) runtime.close();
    runtimes.clear();
  });

  return {
    current,
    id: () => selected,
    load,
    use: reserveRuntime(load, reservations, deferReap),
    relay,
    select(this: void, id: SessionId) {
      if (id === selected) return;
      const existing = runtimes.get(id);
      const next = existing ?? options.create(id);
      current().audio.endForSwitch();
      if (existing) next.activate();
      runtimes.set(id, next);
      selected = id;
      options.store.conversations.select(options.folder, id);
      options.store.recordEvent(id, 'conversation.selected', { sessionId: id });
      deferReap();
    },
    prepareDelete(this: void, id: SessionId): (() => void) | undefined {
      const runtime = runtimes.get(id);
      if (!runtime) return;
      runtime.audio.endForSwitch();
      return () => runtime.activate();
    },
    remove(this: void, id: SessionId) {
      const runtime = runtimes.get(id);
      runtimes.delete(id);
      runtime?.close(true);
    },
    close: () => relay.close(),
  };
}

function reserveRuntime<T>(
  load: (id: SessionId) => T,
  reservations: Map<T, number>,
  deferReap: () => void,
) {
  return <R>(id: SessionId, operation: (runtime: T) => R): R => {
    const runtime = load(id);
    reservations.set(runtime, (reservations.get(runtime) ?? 0) + 1);
    const release = () => {
      const remaining = reservations.get(runtime)! - 1;
      if (remaining) reservations.set(runtime, remaining);
      else reservations.delete(runtime);
      deferReap();
    };
    let pending = false;
    try {
      const result = operation(runtime);
      if (result instanceof Promise) {
        pending = true;
        void result.then(release, release);
      }
      return result;
    } finally {
      if (!pending) release();
    }
  };
}

function routedRelay(current: () => OwnedRuntime, close: () => void): AudioRelay {
  const links = new Map<ClientLink, AudioRelay>();
  return {
    attach(link) {
      const runtime = current();
      runtime.prepareCall?.();
      const owner = runtime.audio;
      links.set(link, owner);
      owner.attach(link);
    },
    receive(link, data) {
      links.get(link)?.receive(link, data);
    },
    detach(link) {
      links.get(link)?.detach(link);
      links.delete(link);
    },
    revoke(link) {
      links.get(link)?.revoke(link);
    },
    close() {
      close();
      links.clear();
    },
  };
}
