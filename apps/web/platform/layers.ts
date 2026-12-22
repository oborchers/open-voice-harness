/** Closes one layer. Returns false while it has to stay open. */
export type CloseLayer = () => boolean | void;

const depth = (view: Window) => (view.history.state as { layer?: number } | null)?.layer ?? 0;

/**
 * The layers above the current view: drawers, full pages and dialogs. Each open layer owns one
 * history entry with the address of the view, so Back closes the top one and nothing else.
 * An entry is added at once. It is given back only after the interface has settled, so a
 * layer that replaces another reuses its entry.
 */
export function historyLayers(view: Window) {
  const open: { close: CloseLayer }[] = [];
  /** Closed by Back without an entry of their own, such as menus. */
  const passing = new Set<{ close: CloseLayer }>();
  /** Writes to the view below the layers, waiting for history to get there. */
  const waiting: (() => void)[] = [];
  let traversing = false;
  let cancel: number | undefined;

  const step = (delta: number) => {
    traversing = true;
    view.history.go(delta);
  };
  const push = () => {
    for (let layer = depth(view) + 1; layer <= open.length; layer++)
      view.history.pushState({ ...(view.history.state as object | null), layer }, '');
  };
  const sync = () => {
    cancel = undefined;
    if (traversing) return;
    const surplus = depth(view) - open.length;
    if (surplus > 0) return step(-surplus);
    push();
  };
  const schedule = () => {
    if (depth(view) !== open.length) cancel ??= view.setTimeout(sync, 0);
  };
  const userWentBack = () => {
    passing.forEach((layer) => layer.close());
    while (open.length > depth(view)) {
      const top = open.at(-1)!;
      if (top.close() === false) break;
      const at = open.indexOf(top);
      if (at >= 0) open.splice(at, 1);
    }
    // A layer that stays gets its entry back; an entry left without a layer is stepped over.
    sync();
  };

  return {
    /** How many history entries lie above the view. */
    depth: () => depth(view),
    /** True while a step through history is under way. */
    busy: () => traversing,
    schedule,
    /** Adds a layer and returns how to remove it once it is no longer shown. */
    add(close: CloseLayer, entry: boolean): () => void {
      const layer = { close };
      if (!entry) {
        passing.add(layer);
        return () => void passing.delete(layer);
      }
      open.push(layer);
      if (!traversing) push();
      return () => {
        const at = open.indexOf(layer);
        if (at < 0) return;
        open.splice(at, 1);
        schedule();
      };
    },
    /** Writes to the view itself: steps below the layers first, which get new entries after. */
    below(write: () => void): void {
      if (!traversing && !depth(view)) return write();
      waiting.push(write);
      if (!traversing) step(-depth(view));
    },
    /** True when the view below has settled and may be read again. */
    popped(): boolean {
      if (!traversing) {
        userWentBack();
        return true;
      }
      traversing = false;
      if (waiting.length && depth(view)) {
        step(-depth(view));
        return false;
      }
      const writes = waiting.splice(0);
      writes.forEach((write) => write());
      sync();
      return !writes.length;
    },
  };
}
