import { InputError } from '@ovh/core/contracts';
import { conversationId, type Store } from '@ovh/core';
import type { AudioRelay, ClientLink, LiveVoiceSelection, SessionId } from '@ovh/core/contracts';
import type { VoiceRelay } from '../ingress/audio';

function busyReason(store: Store, id: SessionId, audio: VoiceRelay): string | undefined {
  if (audio.callActive) return 'A voice call is running.';
  const { tasks, requests } = store.snapshot(id);
  // A waiting or unknown mailbox task has no work here that new settings could cut off.
  const running = tasks.filter(
    (task) => !task.data.mailbox || !['queued', 'unknown'].includes(task.state),
  );
  if (running.length) return 'Agent tasks are running.';
  if (requests.length) return 'A question is waiting for your answer.';
  if (store.typed.pending(id)) return 'A typed message is being answered.';
}

/** Ends the call of a conversation about to be deleted and returns how to resume it. */
function pauseForDelete(runtime: OwnedRuntime | undefined): (() => void) | undefined {
  if (!runtime) return;
  runtime.audio.endForSwitch();
  return () => runtime.activate();
}

function busyAcross(
  store: Store,
  runtimes: ReadonlyMap<SessionId, OwnedRuntime>,
  reservations: number,
): string | undefined {
  if (reservations) return 'A request is in progress.';
  for (const [id, runtime] of runtimes) {
    const reason = busyReason(store, id, runtime.audio);
    if (reason) return reason;
    if (runtime.dispatcher?.hasDeferred) return 'Voice tools are still running.';
  }
}

interface OwnedRuntime {
  audio: VoiceRelay;
  liveVoice?(): LiveVoiceSelection;
  dispatcher?: { readonly hasDeferred: boolean };
  activate(): void;
  prepareCall?(): void;
  close(deleted?: boolean): void;
}
function ownsWork(store: Store, id: SessionId, runtime: OwnedRuntime): boolean {
  const { tasks, requests } = store.snapshot(id);
  return Boolean(
    runtime.dispatcher?.hasDeferred ||
    tasks.length ||
    requests.length ||
    store.typed.pending(id) ||
    store.remoteMcp.pending(id, 1).length,
  );
}

function displayedCallControl(
  store: Store,
  folder: string,
  current: () => OwnedRuntime,
  selected: () => SessionId,
) {
  return {
    status(owner: string) {
      const runtime = current();
      const call = runtime.audio.describeCall(owner);
      if (!call) return null;
      const { id, title, titleSource } = store.conversations.get(
        folder,
        conversationId(selected()),
      );
      const voice = runtime.liveVoice?.();
      return {
        ...call,
        conversationId: id,
        title,
        ...(titleSource ? { titleSource } : {}),
        ...(voice ? { voice } : {}),
      };
    },
    end: (owner: string, id: string) => current().audio.endByOperator(owner, id),
  };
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
      if (ownsWork(options.store, id, runtime)) continue;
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
      // A request that outlived a reload must not revive the old settings.
      if (closed) throw new InputError('Settings changed. Send the request again.');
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
    displayedCall: displayedCallControl(options.store, options.folder, current, () => selected),
    /** Why replacing these runtimes now would cut off work. */
    busy: () => busyAcross(options.store, runtimes, reservations.size),
    id: () => selected,
    load,
    peek: (id: SessionId) => runtimes.get(id),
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
    prepareDelete: (id: SessionId) => pauseForDelete(runtimes.get(id)),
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
