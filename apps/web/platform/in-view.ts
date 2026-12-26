const tickMs = 250;
/** Ticks in a row that a row has to stay in view, which makes about a second. */
const ticksToSee = 5;

interface Row {
  seen: () => void;
  ticks: number;
}

/** Whether the middle of the element is what the user looks at, with nothing over it. */
function uncovered(element: Element): boolean {
  const page = element.ownerDocument;
  if (page.visibilityState !== 'visible' || element.closest('[inert]')) return false;
  const box = element.getBoundingClientRect();
  const hit = page.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return !!hit && element.contains(hit);
}

/**
 * Says once when the user had an element on the screen: at least half of it in view, on a visible
 * page and with nothing over it, for about a second. Time in a hidden page does not count.
 */
class InViewWatcher {
  private readonly rows = new Map<Element, Row>();
  private readonly inView = new Set<Element>();
  private observer: IntersectionObserver | undefined;
  private view: (Window & typeof globalThis) | undefined;
  private timer: number | undefined;

  watch(element: Element, seen: () => void): () => void {
    const view = element.ownerDocument.defaultView;
    if (!view?.IntersectionObserver) return () => {};
    if (!this.observer) {
      this.view = view;
      this.observer = new view.IntersectionObserver((entries) => this.moved(entries), {
        threshold: 0.5,
      });
      view.document.addEventListener('visibilitychange', this.restart);
    }
    this.rows.set(element, { seen, ticks: 0 });
    this.observer.observe(element);
    return () => this.drop(element);
  }

  private moved(entries: IntersectionObserverEntry[]): void {
    for (const { target, isIntersecting, intersectionRatio } of entries) {
      const row = this.rows.get(target);
      if (!row) continue;
      // The ratio at the threshold can come out a little short of it.
      if (isIntersecting && intersectionRatio > 0.49) this.inView.add(target);
      else {
        this.inView.delete(target);
        row.ticks = 0;
      }
    }
    this.schedule();
  }

  private readonly restart = () => {
    for (const row of this.rows.values()) row.ticks = 0;
  };

  private tick(): void {
    for (const element of this.inView) {
      const row = this.rows.get(element)!;
      row.ticks = uncovered(element) ? row.ticks + 1 : 0;
      if (row.ticks < ticksToSee) continue;
      this.drop(element);
      row.seen();
    }
  }

  /** The clock runs only while something is in view. */
  private schedule(): void {
    if (this.inView.size) this.timer ??= this.view!.setInterval(() => this.tick(), tickMs);
    else if (this.timer !== undefined) {
      this.view!.clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private drop(element: Element): void {
    if (!this.rows.delete(element)) return;
    this.observer!.unobserve(element);
    this.inView.delete(element);
    this.schedule();
    if (this.rows.size) return;
    this.observer!.disconnect();
    this.observer = undefined;
    this.view!.document.removeEventListener('visibilitychange', this.restart);
  }
}

export function inViewWatcher(): Pick<InViewWatcher, 'watch'> {
  return new InViewWatcher();
}
