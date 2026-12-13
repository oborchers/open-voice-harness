import type { AudioRelay, SessionId } from '@ovh/core/contracts';

interface Activated {
  runtimes: { id(): SessionId; select(id: SessionId): void; busy(): string | undefined };
  close(): void;
}

/** Audio links always reach the runtime that is current when they arrive. */
export function runtimeRelay(runtimes: () => { relay: AudioRelay } | undefined): AudioRelay {
  return {
    attach: (link) => runtimes()?.relay.attach(link),
    receive: (link, data) => runtimes()?.relay.receive(link, data),
    detach: (link) => runtimes()?.relay.detach(link),
    revoke: (link) => runtimes()?.relay.revoke(link),
    close: () => {},
  };
}

/** A replacement failed and the previous runtime could not be built again. */
export class RuntimeLost extends Error {}

/** Holds the running runtime and replaces it when the files on disk change. */
export function activeRuntime<Loaded, Runtime extends Activated>(
  initial: Loaded,
  ports: {
    load(): Loaded;
    /** Validates first. Returns nothing while no voice provider is configured. */
    prepare(target: Loaded): ((selected: SessionId | undefined) => Runtime) | undefined;
  },
) {
  let active: Runtime | undefined;
  let current = initial;
  const prepare = (target: Loaded) => {
    const build = ports.prepare(target);
    return () => {
      current = target;
      if (build) active = build(active?.runtimes.id());
    };
  };
  return {
    prepare,
    active: () => active,
    current: () => current,
    /** Only for an idle runtime: everything it owns is closed. */
    reload() {
      const previous = current;
      const next = ports.load();
      // Refuse before closing anything: without a provider there is no runtime to build.
      if (!ports.prepare(next)) throw new Error('No voice provider is configured');
      const activate = prepare(next);
      const selected = active?.runtimes.id();
      active?.close();
      try {
        activate();
      } catch (error) {
        try {
          prepare(previous)();
        } catch {
          throw new RuntimeLost(error instanceof Error ? error.message : 'unknown error');
        }
        throw error;
      }
      if (selected && active!.runtimes.id() !== selected) active!.runtimes.select(selected);
    },
  };
}
